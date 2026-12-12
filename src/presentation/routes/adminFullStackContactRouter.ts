import { Router, Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import { FullStackContactModel, normalizeFullStackContactStatus } from "../../infrastructure/database/fullStackContact/fullStackContactModel";
import { authMiddleware } from "../middleware/authMiddleware";
import { newInStatusCondition, NEW_IN_STATUS_WINDOW_MS } from "../../infrastructure/database/shared/statusTiming";
import { fssAttachmentStore } from "../../infrastructure/middleware/attachmentUpload";
import { createAttachmentHandlers } from "../controllers/attachmentHandlers";
import { fixNoteGrammar, NoteGrammarError } from "../../infrastructure/external/noteGrammarFixer";
import { NotificationModel, buildAssignmentTitle } from "../../infrastructure/database/notification/notificationModel";
import { SystemUserModel } from "../../infrastructure/database/systemUser/systemUserModel";

export const adminFullStackContactRouter = Router();

adminFullStackContactRouter.use(authMiddleware);

// Map retired statuses (e.g. "Contacted") sent by older clients to their replacement.
adminFullStackContactRouter.use((req: Request, _res: Response, next: NextFunction) => {
  if (req.body && typeof req.body.status === "string") {
    req.body.status = normalizeFullStackContactStatus(req.body.status);
  }
  next();
});

// Normalise a single id / array of ids from the request into unique ObjectIds (invalid values dropped)
const toObjectIds = (input: unknown): mongoose.Types.ObjectId[] => {
  const list = Array.isArray(input) ? input : input ? [input] : [];
  const unique = new Set<string>();
  for (const v of list) {
    const s = String((v as any)?._id ?? v);
    if (mongoose.Types.ObjectId.isValid(s)) unique.add(s);
  }
  return [...unique].map((s) => new mongoose.Types.ObjectId(s));
};

// List order: statuses earlier in this array appear first (anything else goes last)
const STATUS_PRIORITY = ["In Discussion", "Need Follow Up", "Pending", "Hold", "Lost", "Completed"];

// Find an existing contact whose client/company name matches (case-insensitive, extra spaces ignored)
const escapeRegex = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const findDuplicateByName = async (rawName: string, excludeId?: string) => {
  const clean = rawName.trim().replace(/\s+/g, " ");
  if (!clean) return null;
  const pattern = new RegExp(`^\\s*${escapeRegex(clean).replace(/ /g, "\\s+")}\\s*$`, "i");
  const filter: any = { $or: [{ name: pattern }, { companyName: pattern }] };
  if (excludeId && mongoose.Types.ObjectId.isValid(excludeId)) {
    filter._id = { $ne: new mongoose.Types.ObjectId(excludeId) };
  }
  return FullStackContactModel.findOne(filter).select("name companyName").lean();
};

// GET /check-duplicate?name=...&excludeId=... - Live duplicate client-name check for the forms
adminFullStackContactRouter.get("/check-duplicate", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const name = typeof req.query.name === "string" ? req.query.name : "";
    const excludeId = typeof req.query.excludeId === "string" ? req.query.excludeId : undefined;
    const existing = await findDuplicateByName(name, excludeId);
    res.status(200).json({
      success: true,
      data: { exists: !!existing, name: existing ? existing.companyName || existing.name : "" },
    });
  } catch (error) {
    next(error);
  }
});

// GET / - List contacts with filters, search, pagination, and stats
adminFullStackContactRouter.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const search = (req.query.search as string || "").trim();
    const status = req.query.status as string;
    const service = req.query.service as string;
    const state = req.query.state as string;
    const assignedTo = req.query.assignedTo as string;
    const scheduledDate = req.query.scheduledDate as string;

    const isStaff = req.user?.role === "staff";
    const currentUserId = req.user?.userId;

    const query: any = {};

    if (isStaff) {
      if (currentUserId && mongoose.Types.ObjectId.isValid(currentUserId)) {
        query.assignedTo = new mongoose.Types.ObjectId(currentUserId);
      } else {
        query.assignedTo = { $exists: true, $ne: null, $in: [] };
      }
    } else {
      if (assignedTo === "unassigned") {
        query.assignedTo = { $in: [null, []] };
      } else if (assignedTo && assignedTo !== "all") {
        if (mongoose.Types.ObjectId.isValid(assignedTo)) {
          query.assignedTo = new mongoose.Types.ObjectId(assignedTo);
        }
      }
    }

    if (scheduledDate === "any") {
      query.scheduledDate = { $exists: true, $ne: null };
    } else if (scheduledDate) {
      const start = new Date(scheduledDate);
      start.setUTCHours(0, 0, 0, 0);
      const end = new Date(scheduledDate);
      end.setUTCHours(23, 59, 59, 999);
      if (req.query.includeOverdue === "true") {
        // "Today" view: scheduled for this day, plus earlier follow-ups that still need action
        // (otherwise a lead whose date passed without a call silently disappears from the list).
        query.$and = [
          {
            $or: [
              { scheduledDate: { $gte: start, $lte: end } },
              { scheduledDate: { $lt: start }, status: { $in: ["Pending", "Need Follow Up"] } },
            ],
          },
        ];
      } else {
        query.scheduledDate = { $gte: start, $lte: end };
      }
    }

    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const orConditions: any[] = [
        { name: { $regex: escaped, $options: "i" } },
        { phone: { $regex: escaped, $options: "i" } },
        { email: { $regex: escaped, $options: "i" } },
        { companyName: { $regex: escaped, $options: "i" } },
        { service: { $regex: escaped, $options: "i" } },
        { state: { $regex: escaped, $options: "i" } },
        { website: { $regex: escaped, $options: "i" } },
        { comment: { $regex: escaped, $options: "i" } },
      ];
      query.$or = orConditions;
    }

    const listQuery: any = { ...query };
    if (status && status !== "all") {
      listQuery.status = normalizeFullStackContactStatus(status);
    }
    if (service && service !== "all") {
      listQuery.service = service;
    }
    if (state && state !== "all") {
      listQuery.state = state;
    }
    // "New" filter: entered its current status within the last 24 hours (combines with the status filter).
    if (req.query.newOnly === "true") {
      Object.assign(listQuery, newInStatusCondition());
    }

    const skip = (page - 1) * limit;
    // Contacts that entered their status in the last 24 hours (the "New" tag) come first, except Lost ones.
    const newSince = new Date(Date.now() - NEW_IN_STATUS_WINDOW_MS);

    const [contacts, filteredTotal, total, pendingCount, contactedCount, needFollowUpCount, convertedCount, newCount, rawServices, rawStates] = await Promise.all([
      FullStackContactModel.aggregate([
        { $match: listQuery },
        {
          $addFields: {
            statusRank: {
              $switch: {
                branches: STATUS_PRIORITY.map((s, i) => ({
                  case: { $eq: ["$status", s] },
                  then: i,
                })),
                default: STATUS_PRIORITY.length,
              },
            },
            newAt: {
              $cond: [
                {
                  $and: [
                    { $gte: [{ $ifNull: ["$statusChangedAt", new Date(0)] }, newSince] },
                    { $ne: ["$status", "Lost"] },
                  ],
                },
                "$statusChangedAt",
                null,
              ],
            },
          },
        },
        { $sort: { newAt: -1, statusRank: 1, createdAt: -1, _id: -1 } },
        { $skip: skip },
        { $limit: limit },
        { $project: { statusRank: 0, newAt: 0 } },
      ]).then((docs) =>
        FullStackContactModel.populate(docs, {
          path: "assignedTo",
          select: "fullName username role",
        })
      ),
      FullStackContactModel.countDocuments(listQuery),
      FullStackContactModel.countDocuments(query),
      FullStackContactModel.countDocuments({ ...query, status: "Pending" }),
      // "Contacted" is no longer a status: count every contact that has been reached (moved off Pending).
      FullStackContactModel.countDocuments({ ...query, status: { $nin: ["Pending", null, ""] } }),
      FullStackContactModel.countDocuments({ ...query, status: "Need Follow Up" }),
      FullStackContactModel.countDocuments({ ...query, status: { $in: ["Converted", "Completed"] } }),
      FullStackContactModel.countDocuments({ ...query, ...newInStatusCondition() }),
      FullStackContactModel.distinct("service"),
      FullStackContactModel.distinct("state", { state: { $exists: true, $nin: ["", null] } }),
    ]);

    // Per-status counts for the status filter buttons (same scope as stats, ignoring the status filter)
    const statusAgg = await FullStackContactModel.aggregate([
      { $match: query },
      { $group: { _id: "$status", count: { $sum: 1 } } },
    ]);
    const statusCounts: Record<string, number> = {};
    for (const row of statusAgg) {
      if (row._id) statusCounts[row._id] = row.count;
    }

    res.status(200).json({
      success: true,
      data: {
        contacts,
        total: filteredTotal,
        page,
        totalPages: Math.ceil(filteredTotal / limit) || 1,
        services: rawServices.filter(Boolean),
        states: rawStates.filter(Boolean),
        stats: {
          total,
          pending: pendingCount,
          contacted: contactedCount,
          needFollowUp: needFollowUpCount,
          converted: convertedCount,
          newCount,
          statusCounts,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST / - Create a contact manually
adminFullStackContactRouter.post("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      name,
      phone,
      email,
      companyName,
      service,
      state,
      city,
      budget,
      projectDescription,
      website,
      status = "Pending",
      comment = "",
      scheduledDate,
      assignedTo,
    } = req.body;

    // The add form collects a company name; it doubles as the contact's display name.
    const contactName =
      (typeof name === "string" && name.trim()) ||
      (typeof companyName === "string" && companyName.trim()) ||
      "";
    if (!contactName) {
      res.status(400).json({ success: false, message: "Company name is required" });
      return;
    }
    if (!phone || !phone.trim()) {
      res.status(400).json({ success: false, message: "Contact number is required" });
      return;
    }
    if (await findDuplicateByName(contactName)) {
      res.status(409).json({ success: false, message: `A client named "${contactName}" already exists` });
      return;
    }

    const creatorName = (req.user as any)?.username || (req.user as any)?.fullName || "Admin";

    const initialActivity: any[] = [
      {
        type: "status",
        from: "",
        to: status,
        at: new Date(),
        by: creatorName,
      },
    ];

    if (comment && comment.trim()) {
      initialActivity.push({
        type: "comment",
        from: "",
        to: comment.trim(),
        at: new Date(),
        by: creatorName,
      });
    }

    const contact = new FullStackContactModel({
      name: contactName,
      phone: phone.trim(),
      email: email ? email.trim() : "",
      companyName: companyName ? companyName.trim() : "",
      service: service || "Web Development",
      state: state ? state.trim() : "",
      city: city ? city.trim() : "",
      budget: budget ? budget.trim() : "",
      projectDescription: projectDescription ? projectDescription.trim() : "",
      website: website ? website.trim() : "",
      status,
      statusChangedAt: new Date(),
      comment: comment ? comment.trim() : "",
      scheduledDate: scheduledDate ? new Date(scheduledDate) : undefined,
      assignedTo: toObjectIds(assignedTo),
      activityLog: initialActivity,
    });

    await contact.save();
    const populated = await contact.populate("assignedTo", "fullName username role");

    res.status(201).json({
      success: true,
      message: "Contact created successfully",
      data: populated,
    });
  } catch (error) {
    next(error);
  }
});

// PUT /:id - Edit contact details
adminFullStackContactRouter.put("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid contact ID" });
      return;
    }

    const contact = await FullStackContactModel.findById(id);
    if (!contact) {
      res.status(404).json({ success: false, message: "Contact not found" });
      return;
    }

    const {
      name,
      phone,
      email,
      companyName,
      service,
      state,
      city,
      budget,
      projectDescription,
      status,
      assignedTo,
    } = req.body;

    const newName = typeof name === "string" ? name.trim() : "";
    if (newName && newName.toLowerCase() !== contact.name.trim().toLowerCase()) {
      if (await findDuplicateByName(newName, id)) {
        res.status(409).json({ success: false, message: `A client named "${newName}" already exists` });
        return;
      }
    }

    if (name) contact.name = name.trim();
    if (phone) contact.phone = phone.trim();
    if (email !== undefined) contact.email = email.trim();
    if (companyName !== undefined) contact.companyName = companyName.trim();
    if (service) contact.service = service;
    if (state !== undefined) contact.state = state.trim();
    if (city !== undefined) contact.city = city.trim();
    if (budget !== undefined) contact.budget = budget.trim();
    if (projectDescription !== undefined) contact.projectDescription = projectDescription.trim();
    if (status && status !== contact.status) {
      contact.activityLog.push({
        type: "status",
        from: contact.status,
        to: status,
        at: new Date(),
        by: (req.user as any)?.username || "Admin",
      });
      contact.status = status;
      contact.statusChangedAt = new Date();
    }
    if (assignedTo !== undefined) {
      contact.assignedTo = toObjectIds(assignedTo);
    }

    await contact.save();
    const updated = await contact.populate("assignedTo", "fullName username role");

    res.status(200).json({
      success: true,
      message: "Contact updated successfully",
      data: updated,
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /:id/telecall - Update telecalling status & scheduled follow-up
adminFullStackContactRouter.patch("/:id/telecall", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { status, comment, scheduledDate, scheduledAt, website, websiteAudit } = req.body;

    const contact = await FullStackContactModel.findById(id);
    if (!contact) {
      res.status(404).json({ success: false, message: "Contact not found" });
      return;
    }

    const actor = (req.user as any)?.username || (req.user as any)?.fullName || "Admin";

    if (typeof website === "string" && website.trim() !== (contact.website || "")) {
      contact.website = website.trim();
    }

    if (websiteAudit) {
      contact.websiteAudit = {
        overallHealth: websiteAudit.overallHealth || "Needs Improvement",
        issues: Array.isArray(websiteAudit.issues) ? websiteAudit.issues : [],
        report: String(websiteAudit.report || "").trim(),
        actionItems: String(websiteAudit.actionItems || "").trim(),
        auditedBy: actor,
        auditedAt: new Date(),
      };
      contact.activityLog.push({
        type: "comment",
        from: "",
        to: "Website audit report updated",
        at: new Date(),
        by: actor,
      });
    }

    if (status && status !== contact.status) {
      contact.activityLog.push({
        type: "status",
        from: contact.status,
        to: status,
        at: new Date(),
        by: actor,
      });
      contact.status = status;
      contact.statusChangedAt = new Date();
    }

    if (comment && comment.trim() && comment.trim() !== (contact.comment || "").trim()) {
      contact.activityLog.push({
        type: "comment",
        from: contact.comment || "",
        to: comment.trim(),
        at: new Date(),
        by: actor,
      });
      contact.comment = comment.trim();
    }

    const currentSchedule = contact.scheduledDate ? contact.scheduledDate.toISOString().split("T")[0] : "";
    if (scheduledDate && new Date(scheduledDate).toISOString().split("T")[0] !== currentSchedule) {
      const newDate = new Date(scheduledDate);
      contact.activityLog.push({
        type: "schedule",
        from: contact.scheduledDate ? contact.scheduledDate.toISOString().split("T")[0] : "None",
        to: newDate.toISOString().split("T")[0],
        at: new Date(),
        by: actor,
      });
      contact.scheduledDate = newDate;
    }

    if (scheduledAt) {
      contact.scheduledAt = new Date(scheduledAt);
    }

    await contact.save();
    const populated = await contact.populate("assignedTo", "fullName username role");

    res.status(200).json({
      success: true,
      message: "Telecall status updated",
      data: populated,
    });
  } catch (error) {
    next(error);
  }
});

// GET /:id - One contact (used to open a lead from a notification). Staff only see their own leads.
adminFullStackContactRouter.get("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      res.status(404).json({ success: false, message: "Contact not found" });
      return;
    }
    const contact = await FullStackContactModel.findById(id).populate("assignedTo", "fullName username role");
    const isStaff = req.user?.role === "staff";
    const mine = (contact?.assignedTo || []).some((s: any) => String(s?._id ?? s) === req.user?.userId);
    if (!contact || (isStaff && !mine)) {
      res.status(404).json({ success: false, message: "Contact not found or no longer assigned to you" });
      return;
    }
    res.status(200).json({ success: true, data: contact });
  } catch (error) {
    next(error);
  }
});

// PATCH /:id/assign - Assign contact to one or more staff members (staffIds replaces the whole list).
// Staff may only reassign leads they are on (to hand a lead over to a colleague). Newly added
// staff get an in-app notification, with the optional note.
adminFullStackContactRouter.patch("/:id/assign", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const staffIds = toObjectIds(req.body.staffIds ?? req.body.staffId);
    const note = typeof req.body.note === "string" ? req.body.note.trim().slice(0, 500) : "";
    const actorId = req.user?.userId;
    const isStaff = req.user?.role === "staff";

    const contact = await FullStackContactModel.findById(id);
    if (!contact) {
      res.status(404).json({ success: false, message: "Contact not found" });
      return;
    }

    const previousIds: string[] = (contact.assignedTo || []).map(String);
    if (isStaff && !previousIds.includes(String(actorId))) {
      res.status(403).json({ success: false, message: "You can only assign leads that are assigned to you" });
      return;
    }
    if (isStaff && staffIds.length === 0) {
      res.status(400).json({ success: false, message: "Choose a staff member to assign this lead to" });
      return;
    }

    const actor = actorId && mongoose.Types.ObjectId.isValid(actorId)
      ? await SystemUserModel.findById(actorId).select("fullName username").lean()
      : null;
    const actorName = actor?.fullName || actor?.username || "Admin";

    contact.assignedTo = staffIds;
    contact.activityLog.push({
      type: "assignment",
      from: previousIds.length ? previousIds.join(", ") : "Unassigned",
      to: staffIds.length ? staffIds.map(String).join(", ") : "Unassigned",
      at: new Date(),
      by: actorName,
    });
    if (note) {
      contact.activityLog.push({ type: "comment", from: "", to: `Handover note: ${note}`, at: new Date(), by: actorName });
    }

    await contact.save();

    // Notify staff who were not on the lead before (never the person making the change).
    const added = staffIds.filter((s) => !previousIds.includes(String(s)) && String(s) !== String(actorId));
    if (added.length) {
      const leadName = contact.companyName || contact.name;
      await NotificationModel.insertMany(
        added.map((recipient) => ({
          recipient,
          type: "fss_assignment",
          title: buildAssignmentTitle(actorName, leadName, contact.scheduledDate),
          message: note || "",
          link: `full-stack-solutions?open=${contact._id}`,
          contactId: contact._id,
          actor: actor?._id,
          actorName,
        }))
      ).catch((err) => console.error("Failed to create assignment notifications:", err));
    }

    const populated = await contact.populate("assignedTo", "fullName username role");

    res.status(200).json({
      success: true,
      message: "Staff assigned successfully",
      data: populated,
    });
  } catch (error) {
    next(error);
  }
});

// DELETE /:id - Delete a contact
adminFullStackContactRouter.delete("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const deleted = await FullStackContactModel.findByIdAndDelete(id);
    // Remove the contact's attachment files from disk too.
    await Promise.all((deleted?.attachments || []).map((a) => fssAttachmentStore.removeFile(a.fileName)));
    res.status(200).json({ success: true, message: "Contact deleted successfully" });
  } catch (error) {
    next(error);
  }
});

// Call recordings / chat screenshots (multipart field "files", optional "note")
const fssAttachments = createAttachmentHandlers({
  model: FullStackContactModel,
  store: fssAttachmentStore,
  logEntry: (req, text, at) => ({
    type: "comment",
    from: "",
    to: text,
    at,
    by: (req.user as any)?.username || (req.user as any)?.fullName || "Admin",
  }),
});
adminFullStackContactRouter.post("/:id/attachments", fssAttachments.upload);
adminFullStackContactRouter.delete("/:id/attachments/:attachmentId", fssAttachments.remove);

// POST /parse-leads - Convert pasted Google Maps results into structured leads using OpenAI
adminFullStackContactRouter.post("/parse-leads", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawText = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!rawText) {
      res.status(400).json({ success: false, message: "Pasted text is required" });
      return;
    }
    if (rawText.length > 200000) {
      res.status(400).json({ success: false, message: "Pasted text is too large" });
      return;
    }
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      res.status(500).json({ success: false, message: "OPENAI_API_KEY is not configured" });
      return;
    }

    // Shrink the input: keep website URLs, drop the very long Google Maps links
    const cleaned = rawText
      .replace(/\[Website\]\((https?:\/\/[^)\s]+)\)/gi, "Website: $1")
      .replace(/\[([^\]]+)\]\(https?:\/\/(?:www\.)?google\.[^)]*\)/gi, "$1");

    const aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              'You extract business leads from text copied from Google Maps search results. Return JSON: {"leads":[{"name":string,"phone":string,"rating":string,"reviews":string,"category":string,"address":string,"website":string}]}. One entry per business, in the original order. Use "" for any missing field. Phone must be digits/spaces only exactly as shown (no hours text). Ignore review quotes, "Directions", "Open/Closed" hours, and service badges like "On-site services" or "Online estimates". Do not invent data.',
          },
          { role: "user", content: cleaned },
        ],
      }),
    });

    if (!aiRes.ok) {
      const errText = await aiRes.text();
      console.error("OpenAI parse-leads error:", errText);
      res.status(502).json({ success: false, message: "AI parsing failed. Please try again." });
      return;
    }

    const aiJson: any = await aiRes.json();
    let leads: any[] = [];
    try {
      leads = JSON.parse(aiJson?.choices?.[0]?.message?.content || "{}").leads || [];
    } catch {
      res.status(502).json({ success: false, message: "AI returned an invalid response" });
      return;
    }

    const normalized = leads
      .filter((l) => l && typeof l.name === "string" && l.name.trim())
      .map((l) => ({
        name: String(l.name).trim(),
        phone: String(l.phone || "").trim(),
        rating: String(l.rating || "").trim(),
        reviews: String(l.reviews || "").replace(/[()]/g, "").trim(),
        category: String(l.category || "").trim(),
        address: String(l.address || "").trim(),
        website: String(l.website || "").trim(),
      }));

    res.status(200).json({ success: true, data: normalized });
  } catch (error) {
    next(error);
  }
});

// POST /format-audit-report - Transform raw copy-pasted website notes into a structured sales audit report using AI
adminFullStackContactRouter.post("/format-audit-report", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawContent = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    const website = typeof req.body?.website === "string" ? req.body.website.trim() : "";
    const companyName = typeof req.body?.companyName === "string" ? req.body.companyName.trim() : "";

    if (!rawContent) {
      res.status(400).json({ success: false, message: "Please paste your website observations or notes first" });
      return;
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      res.status(500).json({ success: false, message: "OPENAI_API_KEY is not configured" });
      return;
    }

    const userPrompt = `Client Company: ${companyName || "N/A"}\nWebsite URL: ${website || "N/A"}\n\nRaw Website Audit Notes & Observations:\n${rawContent}`;

    const aiRes = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        temperature: 0.3,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              'You are a senior web development & sales consultant for "Full Stack Solutions" (a modern software development and web design agency). The user will paste raw, unorganized notes, copied website text, performance findings, or rough observations from analyzing a client\'s website. Transform this raw text into a professional, structured website audit and telecaller pitch report.\n\nReturn JSON: {"formattedReport": string, "suggestedPitch": string}.\n\nRules for "formattedReport":\n- DO NOT use any markdown header hashes (\'#\', \'##\', \'###\', \'####\'). Never output any \'#\' characters.\n- DO NOT include an introductory heading or title line like "Website Audit Report for ...". Start directly with the first section.\n- Format section headers cleanly without hashes, using plain text with emojis:\n🔍 Key Website Issues & Technical Flaws\n- [bullet points of issues]\n\n📉 Negative Impact on Business\n- [bullet points of business impacts]\n\n🚀 Recommended Solutions by Full Stack Solutions\n- [bullet points of solutions]\n\n💡 Key Opportunities\n- [bullet points of opportunities]\n\nRules for "suggestedPitch":\nA concise 1-sentence sales pitch / closing hook tailored to this specific client that the telecaller can say over the phone.',
          },
          { role: "user", content: userPrompt },
        ],
      }),
    });

    if (!aiRes.ok) {
      const errText = await aiRes.text();
      console.error("OpenAI format-audit-report error:", errText);
      res.status(502).json({ success: false, message: "AI formatting failed. Please try again." });
      return;
    }

    const aiJson: any = await aiRes.json();
    let result = { formattedReport: "", suggestedPitch: "" };
    try {
      result = JSON.parse(aiJson?.choices?.[0]?.message?.content || "{}");
    } catch {
      res.status(502).json({ success: false, message: "AI returned an invalid response" });
      return;
    }

    // Sanitize formattedReport: remove any markdown hashes (#, ##, ###) and title line
    let formattedReport = String(result.formattedReport || rawContent)
      .replace(/^#*\s*Website Audit Report.*$/gim, "")
      .replace(/^#{1,6}\s*/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    res.status(200).json({
      success: true,
      data: {
        formattedReport,
        suggestedPitch: String(result.suggestedPitch || "").replace(/^#{1,6}\s*/gm, "").trim(),
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /summarize-comment - AI corrects grammar and formatting of the note (no summarising, no lead context)
adminFullStackContactRouter.post("/summarize-comment", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawContent = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (!rawContent) {
      res.status(400).json({ success: false, message: "Content is required" });
      return;
    }
    const summary = await fixNoteGrammar(rawContent);
    res.status(200).json({ success: true, data: { summary } });
  } catch (error) {
    if (error instanceof NoteGrammarError) {
      res.status(error.status).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
});

// POST /bulk - Create many contacts at once (skips rows without phone and existing phone numbers)
adminFullStackContactRouter.post("/bulk", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const items: any[] = Array.isArray(req.body?.contacts) ? req.body.contacts : [];
    if (!items.length) {
      res.status(400).json({ success: false, message: "No contacts provided" });
      return;
    }

    if (items.length > 2000) {
      res.status(400).json({ success: false, message: "Too many rows (max 2000 per upload)" });
      return;
    }

    // Compare numbers by their last 10 digits so "99471 22125", "9947122125" and "+91 99471 22125" match
    const digits = (p: string) => String(p || "").replace(/\D/g, "").slice(-10);
    const seen = new Set<string>();
    const valid: any[] = [];
    let skippedNoPhone = 0;

    for (const it of items) {
      const name = String(it?.name || "").trim();
      const phone = String(it?.phone || "").trim();
      if (!name || !digits(phone)) {
        skippedNoPhone++;
        continue;
      }
      const key = digits(phone);
      if (seen.has(key)) continue;
      seen.add(key);
      valid.push({ ...it, name, phone });
    }

    // Stored numbers are formatted inconsistently, so normalise them all rather than matching exact strings
    const existing = await FullStackContactModel.find({}, { phone: 1 }).lean();
    const existingSet = new Set(existing.map((e: any) => digits(e.phone)));
    const toInsert = valid.filter((v) => !existingSet.has(digits(v.phone)));
    const by = (req.user as any)?.username || "Admin";

    // Staff only see contacts assigned to them, so their uploads are assigned to themselves
    const uploaderId = req.user?.userId;
    const assignedTo =
      req.user?.role === "staff" && uploaderId && mongoose.Types.ObjectId.isValid(uploaderId)
        ? [new mongoose.Types.ObjectId(uploaderId)]
        : [];

    // Like the Add Contact form, new leads are scheduled for today so they show under "Today"
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const toScheduledDate = (value: unknown): Date => {
      if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(value);
      return today;
    };

    const docs = toInsert.map((v) => ({
      name: v.name,
      phone: v.phone,
      companyName: String(v.companyName || "").trim(),
      website: String(v.website || "").trim(),
      service: String(v.service || "Web Development").trim(),
      city: String(v.city || "").trim(),
      state: String(v.state || "").trim(),
      projectDescription: String(v.projectDescription || "").trim(),
      status: "Pending",
      statusChangedAt: new Date(),
      scheduledDate: toScheduledDate(v.scheduledDate),
      assignedTo,
      activityLog: [{ type: "status", from: "", to: "Pending (imported)", at: new Date(), by }],
    }));

    const created = docs.length ? await FullStackContactModel.insertMany(docs) : [];

    res.status(201).json({
      success: true,
      message: `${created.length} contact(s) imported`,
      data: {
        created: created.length,
        duplicates: valid.length - toInsert.length,
        skippedNoPhone,
      },
    });
  } catch (error) {
    next(error);
  }
});
