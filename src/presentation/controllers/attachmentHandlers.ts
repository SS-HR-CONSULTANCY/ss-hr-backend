import { Request, Response, NextFunction, RequestHandler } from "express";
import mongoose, { Model } from "mongoose";
import multer from "multer";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_FILES,
  AttachmentStore,
  getAttachmentKind,
} from "../../infrastructure/middleware/attachmentUpload";

interface AttachmentHandlerOptions {
  model: Model<any>;
  store: AttachmentStore;
  /** Activity-log entry for an upload or removal, in the shape the model's activityLog expects. */
  logEntry: (req: Request, text: string, at: Date) => Record<string, unknown>;
}

const actorName = (req: Request) =>
  (req.user as any)?.username || (req.user as any)?.fullName || "Admin";

const loadContact = async (model: Model<any>, id: string) =>
  mongoose.Types.ObjectId.isValid(id) ? model.findById(id) : null;

/**
 * Upload (multipart field "files", optional "note") and delete handlers for contact attachments:
 * call recordings and chat screenshots. Responds with the updated contact.
 */
export const createAttachmentHandlers = ({ model, store, logEntry }: AttachmentHandlerOptions) => {
  const upload: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
    store.upload.array("files", ATTACHMENT_MAX_FILES)(req, res, async (uploadError: unknown) => {
      const files = (req.files as Express.Multer.File[]) || [];
      const discardUploads = () => Promise.all(files.map((f) => store.removeFile(f.filename)));
      try {
        if (uploadError) {
          await discardUploads();
          let message = uploadError instanceof Error ? uploadError.message : "Upload failed";
          if (uploadError instanceof multer.MulterError) {
            if (uploadError.code === "LIMIT_FILE_SIZE") message = `Each file must be under ${ATTACHMENT_MAX_BYTES / (1024 * 1024)}MB`;
            if (uploadError.code === "LIMIT_FILE_COUNT") message = `Upload at most ${ATTACHMENT_MAX_FILES} files at a time`;
          }
          res.status(400).json({ success: false, message });
          return;
        }
        if (files.length === 0) {
          res.status(400).json({ success: false, message: "Choose at least one audio file or screenshot" });
          return;
        }

        const contact = await loadContact(model, String(req.params.id));
        if (!contact) {
          await discardUploads();
          res.status(404).json({ success: false, message: "Contact not found" });
          return;
        }

        const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) : "";
        const now = new Date();
        for (const f of files) {
          contact.attachments.push({
            kind: getAttachmentKind(f) || "image",
            fileName: f.filename,
            url: `/uploads/${store.subdir}/${f.filename}`,
            originalName: f.originalname,
            mimeType: f.mimetype,
            size: f.size,
            note,
            uploadedBy: actorName(req),
            uploadedAt: now,
          });
        }
        const audioCount = files.filter((f) => getAttachmentKind(f) === "audio").length;
        const imageCount = files.length - audioCount;
        const parts = [
          audioCount ? `${audioCount} recording${audioCount > 1 ? "s" : ""}` : "",
          imageCount ? `${imageCount} screenshot${imageCount > 1 ? "s" : ""}` : "",
        ].filter(Boolean);
        contact.activityLog.push(logEntry(req, `Attached ${parts.join(" and ")}`, now));

        await contact.save();
        const updated = await contact.populate("assignedTo", "fullName username role");
        res.status(201).json({ success: true, message: `${files.length} file(s) attached`, data: updated });
      } catch (error) {
        await discardUploads();
        next(error);
      }
    });
  };

  const remove: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const contact = await loadContact(model, String(req.params.id));
      if (!contact) {
        res.status(404).json({ success: false, message: "Contact not found" });
        return;
      }
      const attachment = contact.attachments.id(String(req.params.attachmentId));
      if (!attachment) {
        res.status(404).json({ success: false, message: "Attachment not found" });
        return;
      }
      const fileName = attachment.fileName;
      const label = attachment.originalName || (attachment.kind === "audio" ? "recording" : "screenshot");
      attachment.deleteOne();
      contact.activityLog.push(logEntry(req, `Removed attachment: ${label}`, new Date()));
      await contact.save();
      await store.removeFile(fileName);
      const updated = await contact.populate("assignedTo", "fullName username role");
      res.status(200).json({ success: true, message: "Attachment removed", data: updated });
    } catch (error) {
      next(error);
    }
  };

  return { upload, remove };
};
