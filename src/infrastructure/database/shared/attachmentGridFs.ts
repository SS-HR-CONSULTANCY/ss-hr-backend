import crypto from "crypto";
import path from "path";
import type { NextFunction, Request, Response } from "express";
import type multer from "multer";
import mongoose from "mongoose";
import type { GridFSFile } from "mongodb";

const BUCKET_NAME = "attachments";

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  ".mp4": "audio/mp4",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".amr": "audio/amr",
  ".3gp": "audio/3gpp",
  ".webm": "audio/webm",
  ".flac": "audio/flac",
  ".wma": "audio/x-ms-wma",
};

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".bmp": "image/bmp",
};

/**
 * Resolves a browser-playable MIME type for attachment audio/image files.
 * Notably maps `.mp4` audio attachments to `audio/mp4` instead of `application/mp4`
 * so `<audio>` elements work under `X-Content-Type-Options: nosniff`.
 */
export const resolveAttachmentMime = (fileNameOrPath: string, fallback?: string): string => {
  const ext = path.extname(fileNameOrPath).toLowerCase();
  if (AUDIO_MIME_BY_EXT[ext]) return AUDIO_MIME_BY_EXT[ext];
  if (IMAGE_MIME_BY_EXT[ext]) return IMAGE_MIME_BY_EXT[ext];
  if (fallback && fallback !== "application/octet-stream") return fallback;
  return "application/octet-stream";
};

export const getUploadStaticMime = (filePath: string): string | null => {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".mp4") {
    const isAttachmentFolder =
      filePath.includes(`${path.sep}fss-attachments${path.sep}`) ||
      filePath.includes(`${path.sep}lead-attachments${path.sep}`);
    return isAttachmentFolder ? "audio/mp4" : "video/mp4";
  }
  return AUDIO_MIME_BY_EXT[ext] || null;
};

export const getAttachmentBucket = () => {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error("MongoDB connection is not ready for GridFS attachments");
  }
  return new mongoose.mongo.GridFSBucket(db, { bucketName: BUCKET_NAME });
};

export const getGridFsKey = (subdir: string, fileName: string): string =>
  `${path.basename(subdir)}/${path.basename(fileName)}`;

export const findGridFsFile = async (key: string): Promise<GridFSFile | null> => {
  const bucket = getAttachmentBucket();
  const doc = await bucket.find({ filename: key }).sort({ uploadDate: -1 }).limit(1).next();
  return doc || null;
};

export const deleteGridFsFile = async (subdir: string, fileName: string): Promise<void> => {
  if (!fileName) return;
  const bucket = getAttachmentBucket();
  const key = getGridFsKey(subdir, fileName);
  const docs = await bucket.find({ filename: key }).toArray();
  await Promise.all(docs.map((doc) => bucket.delete(doc._id).catch(() => undefined)));
};

/**
 * Multer storage engine that streams uploaded files directly into MongoDB GridFS
 * under `attachments` bucket with filename `<subdir>/<uuid><ext>`.
 */
export const createGridFsMulterStorage = (subdir: string): multer.StorageEngine => ({
  _handleFile: (_req: Request, file: Express.Multer.File, cb) => {
    let settled = false;
    const finish = (err: unknown, info?: Partial<Express.Multer.File>) => {
      if (settled) return;
      settled = true;
      cb(err as Error | null, info);
    };

    try {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "");
      const fileName = `${crypto.randomUUID()}${ext}`;
      const key = getGridFsKey(subdir, fileName);
      const contentType = resolveAttachmentMime(file.originalname, file.mimetype);
      const bucket = getAttachmentBucket();

      const uploadStream = bucket.openUploadStream(key, {
        metadata: {
          subdir,
          originalName: file.originalname,
          contentType,
        },
      });

      file.stream.on("error", (err) => {
        uploadStream.destroy();
        finish(err);
      });

      uploadStream.on("error", (err) => {
        finish(err);
      });

      uploadStream.on("finish", () => {
        finish(null, {
          filename: fileName,
          size: uploadStream.length,
        });
      });

      file.stream.pipe(uploadStream);
    } catch (err) {
      finish(err);
    }
  },

  _removeFile: (_req: Request, file: Express.Multer.File, cb) => {
    if (!file.filename) {
      cb(null);
      return;
    }
    deleteGridFsFile(subdir, file.filename)
      .then(() => cb(null))
      .catch((err) => cb(err as Error));
  },
});

const parseByteRange = (
  rangeHeader: string,
  totalLength: number
): { start: number; end: number } | "invalid" => {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";

  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return "invalid";
    const start = Math.max(0, totalLength - suffixLength);
    return { start, end: totalLength - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd ? Math.min(Number(rawEnd), totalLength - 1) : totalLength - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalLength || start > end) {
    return "invalid";
  }
  return { start, end };
};

/**
 * Serves uploaded attachment files stored in MongoDB GridFS when not found on local disk.
 * Supports HTTP Range requests so browser `<audio>` players can stream and seek.
 */
export const serveGridFsUpload = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    next();
    return;
  }

  const segments = req.path.split("/").filter(Boolean);
  if (segments.length !== 2) {
    next();
    return;
  }

  const [subdir, fileName] = segments;
  if (subdir !== "fss-attachments" && subdir !== "lead-attachments") {
    next();
    return;
  }

  try {
    const key = getGridFsKey(subdir, decodeURIComponent(fileName));
    const doc = await findGridFsFile(key);
    if (!doc) {
      next();
      return;
    }

    const totalLength = doc.length;
    const metaType = typeof doc.metadata?.contentType === "string" ? doc.metadata.contentType : undefined;
    const contentType = resolveAttachmentMime(fileName, metaType);

    res.setHeader("Content-Type", contentType);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    if (doc.uploadDate) {
      res.setHeader("Last-Modified", doc.uploadDate.toUTCString());
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader && totalLength > 0) {
      const parsed = parseByteRange(rangeHeader, totalLength);
      if (parsed === "invalid") {
        res.status(416).setHeader("Content-Range", `bytes */${totalLength}`).end();
        return;
      }
      const { start, end } = parsed;
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${totalLength}`);
      res.setHeader("Content-Length", String(end - start + 1));

      if (req.method === "HEAD") {
        res.end();
        return;
      }

      const stream = getAttachmentBucket().openDownloadStream(doc._id, {
        start,
        end: end + 1, // GridFS `end` is exclusive while HTTP Range `end` is inclusive
      });
      res.on("close", () => stream.destroy());
      stream.on("error", next);
      stream.pipe(res);
      return;
    }

    res.status(200);
    res.setHeader("Content-Length", String(totalLength));
    if (req.method === "HEAD") {
      res.end();
      return;
    }

    const stream = getAttachmentBucket().openDownloadStream(doc._id);
    res.on("close", () => stream.destroy());
    stream.on("error", next);
    stream.pipe(res);
  } catch (err) {
    next(err);
  }
};
