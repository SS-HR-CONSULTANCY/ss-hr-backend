import mongoose, { Document, Schema, Types } from "mongoose";
import { ContactAttachmentSchema, type ContactAttachmentArray } from "../shared/attachmentSchema";

export interface IImportedCustomer extends Document {
  name: string;
  email: string;
  phone: string;
  state: string;
  designations: string[];
  cvUrl: string;
  linkedinUrl?: string;
  source: string;
  status: string;
  isNewLead?: boolean;
  comment: string;
  scheduledDate?: Date;
  scheduledAt?: Date;
  statusChangedAt?: Date;
  assignedTo?: Types.ObjectId | any;
  activityLog: IImportedCustomerActivity[];
  attachments: ContactAttachmentArray;
  createdAt: Date;
  updatedAt: Date;
}

export const IMPORTED_CUSTOMER_STATUSES = [
  'Pending',
  'Need Follow Up',
  'Hold',
  'Not Interested',
  'Processing Application',
  'Completed',
];

// Retired statuses and the status each one now maps to.
export const RETIRED_STATUS_MAP: Record<string, string> = {
  'Contacted': 'Need Follow Up',
  'Re-contacted': 'Need Follow Up',
  'Recontacted': 'Need Follow Up',
  'Rejected Application': 'Not Interested',
};

/** Maps a retired status to its replacement; other values pass through unchanged. */
export const normalizeImportedCustomerStatus = (status: string): string =>
  RETIRED_STATUS_MAP[status] ?? status;

export type ImportedCustomerActivityType = 'status' | 'comment' | 'schedule' | 'state' | 'assignment';

export interface IImportedCustomerActivity {
  type: ImportedCustomerActivityType;
  from?: string;
  to?: string;
  at: Date;
  by?: Types.ObjectId;
}

const ActivitySchema = new Schema<IImportedCustomerActivity>(
  {
    type: { type: String, enum: ['status', 'comment', 'schedule', 'state', 'assignment'], required: true },
    from: { type: String, default: '' },
    to: { type: String, default: '' },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: 'SystemUser' },
  },
  { _id: false }
);

const ImportedCustomerSchema = new Schema<IImportedCustomer>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    state: { type: String, trim: true },
    designations: { type: [String], default: [] },
    cvUrl: { type: String, trim: true },
    linkedinUrl: { type: String, trim: true },
    source: { type: String, default: 'ShareMyApps' },
    status: {
      type: String,
      enum: IMPORTED_CUSTOMER_STATUSES,
      default: 'Pending'
    },
    isNewLead: { type: Boolean, default: true },
    comment: { type: String, trim: true, default: '' },
    scheduledDate: { type: Date },
    scheduledAt: { type: Date, index: true },
    // When the contact entered its current status (drives the 24h "New" tag). No default:
    // a default would be applied to old documents on read and mark them all as new.
    statusChangedAt: { type: Date, index: true },
    assignedTo: { type: Schema.Types.ObjectId, ref: 'SystemUser', default: null, index: true },
    activityLog: { type: [ActivitySchema], default: [] },
    // Call recordings and chat screenshots shared with the candidate.
    attachments: { type: [ContactAttachmentSchema], default: [] },
  },
  { timestamps: true }
);

export const ImportedCustomerModel = mongoose.model<IImportedCustomer>("ImportedCustomer", ImportedCustomerSchema);

/**
 * Moves leads still on a retired status to its replacement. Idempotent; runs on server start.
 * Activity history is left untouched so past status changes still read correctly.
 */
export const migrateRetiredImportedCustomerStatuses = async (): Promise<Record<string, number>> => {
  const moved: Record<string, number> = {};
  for (const [from, to] of Object.entries(RETIRED_STATUS_MAP)) {
    const result = await ImportedCustomerModel.updateMany({ status: from }, { $set: { status: to } });
    if (result.modifiedCount > 0) moved[`${from} → ${to}`] = result.modifiedCount;
  }
  return moved;
};
