import { Router } from 'express';
import { importedCustomerController } from '../controllers/importedCustomerController';
import { authMiddleware } from '../middleware/authMiddleware';
import mongoose from 'mongoose';
import { ImportedCustomerModel } from '../../infrastructure/database/importedCustomer/importedCustomerModel';
import { leadAttachmentStore } from '../../infrastructure/middleware/attachmentUpload';
import { createAttachmentHandlers } from '../controllers/attachmentHandlers';

const router = Router();

router.post('/sync', importedCustomerController.syncCustomers);
router.get('/', authMiddleware, importedCustomerController.getCustomers);
router.get('/staff-stats', authMiddleware, importedCustomerController.getStaffStats);
router.patch('/:id/telecall', authMiddleware, importedCustomerController.updateTelecallStatus);
router.patch('/:id/assign', authMiddleware, importedCustomerController.assignStaff);
router.post('/summarize-comment', authMiddleware, importedCustomerController.summarizeComment);

// Call recordings / chat screenshots (multipart field "files", optional "note")
const leadAttachments = createAttachmentHandlers({
  model: ImportedCustomerModel,
  store: leadAttachmentStore,
  logEntry: (req, text, at) => ({
    type: 'comment',
    from: '',
    to: text,
    at,
    by: req.user?.userId && mongoose.Types.ObjectId.isValid(req.user.userId)
      ? new mongoose.Types.ObjectId(req.user.userId)
      : undefined,
  }),
});
router.post('/:id/attachments', authMiddleware, leadAttachments.upload);
router.delete('/:id/attachments/:attachmentId', authMiddleware, leadAttachments.remove);

export default router;
