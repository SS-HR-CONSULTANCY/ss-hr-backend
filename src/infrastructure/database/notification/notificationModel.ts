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
