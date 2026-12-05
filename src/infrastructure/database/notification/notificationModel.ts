import mongoose, { Schema, Document, Types } from "mongoose";

export type NotificationType = "fss_assignment";

export interface INotification extends Document {
  recipient: Types.ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  /** Admin-portal path to open, e.g. "full-stack-solutions?open=<contactId>". */
  link?: string;
  contactId?: Types.ObjectId;
  actor?: Types.ObjectId;
  actorName?: string;
  read: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const NotificationSchema = new Schema<INotification>(
  {
    recipient: { type: Schema.Types.ObjectId, ref: "SystemUser", required: true, index: true },
    type: { type: String, required: true },
    title: { type: String, required: true },
    message: { type: String, default: "" },
    link: { type: String },
    contactId: { type: Schema.Types.ObjectId },
    actor: { type: Schema.Types.ObjectId, ref: "SystemUser" },
    actorName: { type: String },
    read: { type: Boolean, default: false, index: true },
  },
  { timestamps: true }
);

NotificationSchema.index({ recipient: 1, createdAt: -1 });
// Old notifications clear themselves after 60 days.
NotificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 24 * 60 * 60 });

export const NotificationModel = mongoose.model<INotification>("Notification", NotificationSchema);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "05 Dec 2026" (follow-up dates are stored as UTC midnight). */
export const formatFollowUpDate = (date?: Date | string | null): string => {
  if (!date) return "";
  const d = new Date(date);
  if (isNaN(d.getTime())) return "";
  return `${String(d.getUTCDate()).padStart(2, "0")} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

/** One-line assignment notification, e.g. "Fathima assigned a lead of Shiji Associates for follow up on 05 Dec 2026". */
export const buildAssignmentTitle = (actorName: string, leadName: string, followUpDate?: Date | string | null) => {
  const date = formatFollowUpDate(followUpDate);
  return `${actorName} assigned a lead${leadName ? ` of ${leadName}` : ""} for follow up${date ? ` on ${date}` : ""}`;
};

/**
 * Brings assignment notifications saved in older formats up to the current one-line title
 * (with the lead's follow-up date). Idempotent: titles already ending in a date are skipped.
 */
export const migrateOldAssignmentNotifications = async (): Promise<number> => {
  const old = await NotificationModel.find({
    type: "fss_assignment",
    $or: [{ title: / assigned you a lead$/ }, { title: / for follow up$/ }],
  })
    .select("title message contactId")
    .lean();
  if (!old.length) return 0;

  const contactIds = old.map((n) => n.contactId).filter(Boolean);
  const contacts = await mongoose
    .model("FullStackContact")
    .find({ _id: { $in: contactIds } })
    .select("scheduledDate companyName name")
    .lean<{ _id: Types.ObjectId; scheduledDate?: Date; companyName?: string; name?: string }[]>();
  const byId = new Map(contacts.map((c) => [String(c._id), c]));

  let updated = 0;
  for (const n of old) {
    const contact = n.contactId ? byId.get(String(n.contactId)) : undefined;
    let actor: string;
    let lead: string;
    if (/ assigned you a lead$/.test(n.title)) {
      actor = n.title.replace(/ assigned you a lead$/, "");
      lead = (n.message || "").replace(/ \([^)]*\) needs your follow-up\.$/, "").replace(/:.*$/, "").trim();
    } else {
      const m = n.title.match(/^(.*) assigned a lead(?: of (.*))? for follow up$/);
      if (!m) continue;
      actor = m[1];
      lead = m[2] || "";
    }
    lead = lead || contact?.companyName || contact?.name || "";
    const title = buildAssignmentTitle(actor, lead, contact?.scheduledDate);
    if (title === n.title && !n.message) continue;
    await NotificationModel.updateOne({ _id: n._id }, { $set: { title, message: "" } });
    updated++;
  }
  return updated;
};
