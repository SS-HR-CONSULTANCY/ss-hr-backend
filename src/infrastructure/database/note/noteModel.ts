import mongoose, { Document, Schema, Types } from "mongoose";

export const NOTE_COLORS = ["yellow", "pink", "blue", "green", "purple", "orange"] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export interface INote extends Document {
  userId: Types.ObjectId; // owner (SystemUser) – every note is private to its owner
  title: string;
  content: string;
  color: NoteColor;
  pinned: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const NoteSchema = new Schema<INote>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "SystemUser", required: true, index: true },
    title: { type: String, default: "", trim: true, maxlength: 200 },
    content: { type: String, default: "", maxlength: 10000 },
    color: { type: String, enum: NOTE_COLORS, default: "yellow" },
    pinned: { type: Boolean, default: false },
  },
  { timestamps: true }
);

NoteSchema.index({ userId: 1, pinned: -1, updatedAt: -1 });

export const NoteModel = mongoose.model<INote>("Note", NoteSchema);
