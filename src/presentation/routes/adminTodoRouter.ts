import { Router, Request, Response, NextFunction } from "express";
import { Types } from "mongoose";
import { TodoModel } from "../../infrastructure/database/todo/todoModel";
import { authMiddleware } from "../middleware/authMiddleware";

export const adminTodoRouter = Router();

adminTodoRouter.use(authMiddleware);

const PRIORITIES = ["low", "medium", "high"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

// GET /api/admin/todos – the current user's todos (open first, then completed)
adminTodoRouter.get("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getOwnerId(req, res);
    if (!userId) return;

    const todos = await TodoModel.find({ userId })
      .sort({ completed: 1, createdAt: -1 })
      .lean();

    res.status(200).json({ success: true, message: "Todos fetched", data: todos });
  } catch (error) {
    next(error);
  }
});

// POST /api/admin/todos – create a todo
adminTodoRouter.post("/", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getOwnerId(req, res);
    if (!userId) return;

    const { title, notes, priority, dueDate } = req.body || {};
    if (!title || typeof title !== "string" || !title.trim()) {
      res.status(400).json({ success: false, message: "Title is required" });
      return;
    }

    const todo = await TodoModel.create({
      userId,
      title: title.trim(),
      notes: typeof notes === "string" ? notes.trim() : "",
      priority: PRIORITIES.includes(priority) ? priority : "high",
      dueDate: typeof dueDate === "string" && DATE_RE.test(dueDate) ? dueDate : "",
    });

    res.status(201).json({ success: true, message: "Todo created", data: todo });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/admin/todos/completed – clear all of the user's completed todos
adminTodoRouter.delete("/completed", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getOwnerId(req, res);
    if (!userId) return;

    const result = await TodoModel.deleteMany({ userId, completed: true });
    res.status(200).json({
      success: true,
      message: "Completed todos cleared",
      data: { deletedCount: result.deletedCount },
    });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/admin/todos/:id – update title, notes, priority, due date or completion
adminTodoRouter.patch("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getOwnerId(req, res);
    if (!userId) return;

    const { id } = req.params;
    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid todo id" });
      return;
    }

    const { title, notes, priority, dueDate, completed } = req.body || {};
    const update: Record<string, unknown> = {};

    if (title !== undefined) {
      if (typeof title !== "string" || !title.trim()) {
        res.status(400).json({ success: false, message: "Title cannot be empty" });
        return;
      }
      update.title = title.trim();
    }
    if (typeof notes === "string") update.notes = notes.trim();
    if (priority !== undefined && PRIORITIES.includes(priority)) update.priority = priority;
    if (dueDate !== undefined) {
      update.dueDate = typeof dueDate === "string" && DATE_RE.test(dueDate) ? dueDate : "";
    }
    if (typeof completed === "boolean") {
      update.completed = completed;
      update.completedAt = completed ? new Date() : null;
    }

    const todo = await TodoModel.findOneAndUpdate({ _id: id, userId }, { $set: update }, { new: true });
    if (!todo) {
      res.status(404).json({ success: false, message: "Todo not found" });
      return;
    }

    res.status(200).json({ success: true, message: "Todo updated", data: todo });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/admin/todos/:id – delete one todo
adminTodoRouter.delete("/:id", async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getOwnerId(req, res);
    if (!userId) return;

    const { id } = req.params;
    if (!Types.ObjectId.isValid(id)) {
      res.status(400).json({ success: false, message: "Invalid todo id" });
      return;
    }

    const todo = await TodoModel.findOneAndDelete({ _id: id, userId });
    if (!todo) {
      res.status(404).json({ success: false, message: "Todo not found" });
      return;
    }

    res.status(200).json({ success: true, message: "Todo deleted", data: { _id: id } });
  } catch (error) {
    next(error);
  }
});
