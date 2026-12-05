import mongoose, { Document, Schema, Types } from "mongoose";
import { ContactAttachmentSchema, type ContactAttachmentArray } from "../shared/attachmentSchema";

export interface IFSSActivity {
  type: 'status' | 'comment' | 'schedule' | 'assignment';
  from?: string;
  to?: string;
  at: Date;
  by?: string;
}

export interface IWebsiteAudit {
  overallHealth?: string;
  issues?: string[];
  report?: string;
  actionItems?: string;
  auditedBy?: string;
  auditedAt?: Date;
}

export type { IContactAttachment as IFSSAttachment } from "../shared/attachmentSchema";

export interface IFullStackContact extends Document {
  name: string;
  phone: string;
  email?: string;
  companyName?: string;
  service?: string;
  state?: string;
  city?: string;
  budget?: string;
  projectDescription?: string;
  website?: string;
  websiteAudit?: IWebsiteAudit;
  status: 'Pending' | 'Need Follow Up' | 'In Discussion' | 'Hold' | 'Quotation Sent' | 'Converted' | 'Completed' | 'Lost';
  comment?: string;
  scheduledDate?: Date;
  scheduledAt?: Date;
  statusChangedAt?: Date;
  assignedTo?: Types.ObjectId | any;
  activityLog: IFSSActivity[];
  attachments: ContactAttachmentArray;
  createdAt: Date;
  updatedAt: Date;
}

const FSSActivitySchema = new Schema<IFSSActivity>(
  {
    type: { type: String, enum: ['status', 'comment', 'schedule', 'assignment'], required: true },
    from: { type: String, default: '' },
    to: { type: String, default: '' },
    at: { type: Date, default: Date.now },
    by: { type: String, default: 'Admin' },
  },
  { _id: false }
);

const WebsiteAuditSchema = new Schema<IWebsiteAudit>(
  {
    overallHealth: { type: String, default: 'Needs Improvement' },
    issues: { type: [String], default: [] },
    report: { type: String, default: '' },
    actionItems: { type: String, default: '' },
    auditedBy: { type: String, default: '' },
    auditedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const FullStackContactSchema = new Schema<IFullStackContact>(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true, default: '' },
    companyName: { type: String, trim: true, default: '' },
    service: { 
      type: String, 
      trim: true, 
      default: 'Web Development' 
    },
    state: { type: String, trim: true, default: '' },
    city: { type: String, trim: true, default: '' },
    budget: { type: String, trim: true, default: '' },
    projectDescription: { type: String, trim: true, default: '' },
    website: { type: String, trim: true, default: '' },
    websiteAudit: { type: WebsiteAuditSchema, default: null },
    status: {
      type: String,
      enum: ['Pending', 'Need Follow Up', 'In Discussion', 'Hold', 'Quotation Sent', 'Converted', 'Completed', 'Lost'],
      default: 'Pending',
    },
    comment: { type: String, trim: true, default: '' },
    scheduledDate: { type: Date },
    scheduledAt: { type: Date, index: true },
    // When the contact entered its current status (drives the 24h "New" tag). No default:
    // a default would be applied to old documents on read and mark them all as new.
    statusChangedAt: { type: Date, index: true },
    // Multiple staff can be assigned to one contact. (Legacy single-ObjectId docs are cast to [id] on read.)
    assignedTo: { type: [{ type: Schema.Types.ObjectId, ref: 'SystemUser' }], default: [], index: true },
    activityLog: { type: [FSSActivitySchema], default: [] },
    // Call recordings and chat screenshots shared with the client.
    attachments: { type: [ContactAttachmentSchema], default: [] },
  },
  { timestamps: true }
);

FullStackContactSchema.index({ phone: 1 });
FullStackContactSchema.index({ status: 1 });
FullStackContactSchema.index({ createdAt: -1 });

export const FullStackContactModel = mongoose.model<IFullStackContact>(
  "FullStackContact",
  FullStackContactSchema
);

// Retired statuses and the status each one now maps to.
export const FSS_RETIRED_STATUS_MAP: Record<string, string> = {
  Contacted: 'Need Follow Up',
};

/** Maps a retired status to its replacement; other values pass through unchanged. */
export const normalizeFullStackContactStatus = (status: string): string =>
  FSS_RETIRED_STATUS_MAP[status] ?? status;

/**
 * Moves contacts still on a retired status to its replacement. Idempotent; runs on server start.
 * Activity history is left untouched so past status changes still read correctly.
 */
export const migrateRetiredFullStackContactStatuses = async (): Promise<Record<string, number>> => {
  const moved: Record<string, number> = {};
  for (const [from, to] of Object.entries(FSS_RETIRED_STATUS_MAP)) {
    const result = await FullStackContactModel.updateMany({ status: from }, { $set: { status: to } });
    if (result.modifiedCount > 0) moved[`${from} → ${to}`] = result.modifiedCount;
  }
  return moved;
};
