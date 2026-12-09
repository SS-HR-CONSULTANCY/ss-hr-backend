import mongoose, { Document, Schema, Types } from "mongoose";

export type TodoPriority = "low" | "medium" | "high";

export interface ITodo extends Document {
  userId: Types.ObjectId; // owner (SystemUser) – every todo is private to its owner
  title: string;
  notes: string;
  priority: TodoPriority;
  dueDate?: string; // YYYY-MM-DD
  completed: boolean;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const TodoSchema = new Schema<ITodo>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "SystemUser", required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 300 },
    notes: { type: String, default: "", trim: true, maxlength: 2000 },
    priority: { type: String, enum: ["low", "medium", "high"], default: "high" },
    dueDate: { type: String, default: "" },
    completed: { type: Boolean, default: false, index: true },
    completedAt: { type: Date },
  },
  { timestamps: true }
);

TodoSchema.index({ userId: 1, completed: 1, createdAt: -1 });

export const TodoModel = mongoose.model<ITodo>("Todo", TodoSchema);
