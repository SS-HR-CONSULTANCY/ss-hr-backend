import { Schema, Types } from "mongoose";

/** A call recording or chat screenshot attached to a contact. */
export interface IContactAttachment {
  _id: Types.ObjectId;
  kind: "audio" | "image";
  fileName: string; // stored file name inside the upload sub-folder
  url: string; // path served by the API, e.g. /uploads/<subdir>/<file>
  originalName: string;
  mimeType: string;
  size: number;
  note?: string;
  uploadedBy?: string;
  uploadedAt: Date;
}

export type ContactAttachmentArray = Types.DocumentArray<IContactAttachment & Types.Subdocument>;

export const ContactAttachmentSchema = new Schema<IContactAttachment>({
  kind: { type: String, enum: ["audio", "image"], required: true },
  fileName: { type: String, required: true },
  url: { type: String, required: true },
  originalName: { type: String, default: "" },
  mimeType: { type: String, default: "" },
  size: { type: Number, default: 0 },
  note: { type: String, trim: true, default: "" },
  uploadedBy: { type: String, default: "" },
  uploadedAt: { type: Date, default: Date.now },
});
