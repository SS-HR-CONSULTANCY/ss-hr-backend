import { Router, Request, Response, NextFunction } from "express";
import mongoose from "mongoose";
import { authMiddleware } from "../middleware/authMiddleware";
import { NotificationModel } from "../../infrastructure/database/notification/notificationModel";

/** In-app notifications for the signed-in admin / staff member. */
export const notificationRouter = Router();

notificationRouter.use(authMiddleware);

const currentUserId = (req: Request) => {
  const id = req.user?.userId;
  return id && mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : null;
};

// GET / - Latest notifications plus the unread count
notificationRouter.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const recipient = currentUserId(req);
    if (!recipient) {
      res.status(200).json({ success: true, data: { notifications: [], unreadCount: 0 } });
      return;
    }
    const limit = Math.min(parseInt(req.query.limit as string) || 20, 50);
    const [notifications, unreadCount] = await Promise.all([
      NotificationModel.find({ recipient }).sort({ createdAt: -1 }).limit(limit).lean(),
      NotificationModel.countDocuments({ recipient, read: false }),
    ]);
    res.status(200).json({ success: true, data: { notifications, unreadCount } });
  } catch (error) {
    next(error);
  }
});

// PATCH /read-all - Mark every notification of the user as read
notificationRouter.patch("/read-all", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const recipient = currentUserId(req);
    if (recipient) await NotificationModel.updateMany({ recipient, read: false }, { $set: { read: true } });
    res.status(200).json({ success: true, message: "All notifications marked as read" });
  } catch (error) {
    next(error);
  }
});

// PATCH /:id/read - Mark one notification as read
notificationRouter.patch("/:id/read", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const recipient = currentUserId(req);
    const { id } = req.params;
    if (recipient && mongoose.Types.ObjectId.isValid(id)) {
      await NotificationModel.updateOne({ _id: id, recipient }, { $set: { read: true } });
    }
    res.status(200).json({ success: true, message: "Notification marked as read" });
  } catch (error) {
    next(error);
  }
});
