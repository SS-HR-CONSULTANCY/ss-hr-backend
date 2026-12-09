import { Router, Request, Response, NextFunction } from "express";
import { Types } from "mongoose";
import { NoteModel, NOTE_COLORS } from "../../infrastructure/database/note/noteModel";
import { authMiddleware } from "../middleware/authMiddleware";

export const adminNoteRouter = Router();

adminNoteRouter.use(authMiddleware);

const isColor = (c: unknown): c is (typeof NOTE_COLORS)[number] =>
  typeof c === "string" && (NOTE_COLORS as readonly string[]).includes(c);

// Resolves the logged-in admin/staff user id, or sends 401/403 and returns null.
const getOwnerId = (req: Request, res: Response): Types.ObjectId | null => {
  const userId = req.user?.userId;
  if (req.user?.role !== "admin" && req.user?.role !== "staff") {
    res.status(403).json({ success: false, message: "Forbidden" });
    return null;
  }
  if (!userId || !Types.ObjectId.isValid(userId)) {
    res.status(401).json({ success: false, message: "Unauthorized" });
    return null;
  }
  return new Types.ObjectId(userId);
};

// GET /api/admin/notes – the current user's notes (pinned first, then most recently edited)
adminNoteRouter.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getOwnerId(req, res);
    if (!userId) return;

    const notes = await NoteModel.find({ userId }).sort({ pinned: -1, updatedAt: -1 }).lean();
    res.status(200).json({ success: true, message: "Notes fetched", data: notes });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/notes – create a note (may start empty; the user types into it)
adminNoteRouter.post("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getOwnerId(req, res);
    if (!userId) return;

    const { title, content, color } = req.body || {};
    const note = await NoteModel.create({
      userId,
      title: typeof title === "string" ? title.trim() : "",
      content: typeof content === "string" ? content : "",
      color: isColor(color) ? color : "yellow",
    });

    res.status(201).json({ success: true, message: "Note created", data: note });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/admin/notes/:id – update title, content, colour or pin
adminNoteRouter.patch("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getOwnerId(req, res);
    if (!userId) return;

    const { id } = req.params;
    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid note id" });
      return;
    }

    const { title, content, color, pinned } = req.body || {};
    const update: Record<string, unknown> = {};
    if (typeof title === "string") update.title = title.trim();
    if (typeof content === "string") update.content = content;
    if (isColor(color)) update.color = color;
    if (typeof pinned === "boolean") update.pinned = pinned;

    const note = await NoteModel.findOneAndUpdate(
      { _id: id, userId },
      { $set: update },
      { new: true, runValidators: true }
    );
    if (!note) {
      res.status(404).json({ success: false, message: "Note not found" });
      return;
    }

    res.status(200).json({ success: true, message: "Note updated", data: note });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/admin/notes/:id – delete one note
adminNoteRouter.delete("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getOwnerId(req, res);
    if (!userId) return;

    const { id } = req.params;
    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid note id" });
      return;
    }

    const note = await NoteModel.findOneAndDelete({ _id: id, userId });
    if (!note) {
      res.status(404).json({ success: false, message: "Note not found" });
      return;
    }

    res.status(200).json({ success: true, message: "Note deleted", data: { _id: id } });
  } catch (error) {
    next(error);
  }
});
