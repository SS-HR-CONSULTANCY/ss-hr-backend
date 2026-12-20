import multer from "multer";
import path from "path";
import fs from "fs";
import { createGridFsMulterStorage, deleteGridFsFile } from "../database/shared/attachmentGridFs";

export const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024; // 50MB: long call recordings
export const ATTACHMENT_MAX_FILES = 10;

// Some phones/browsers report call recordings with a generic mimetype, so the extension also counts.
const AUDIO_EXT = new Set([".mp3", ".mp4", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".amr", ".3gp", ".webm", ".flac", ".wma"]);
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".bmp"]);

export const getAttachmentKind = (file: { mimetype: string; originalname: string }): "audio" | "image" | null => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (file.mimetype.startsWith("audio/") || AUDIO_EXT.has(ext)) return "audio";
  if (file.mimetype.startsWith("image/") || IMAGE_EXT.has(ext)) return "image";
  return null;
};

export interface AttachmentStore {
  /** Upload sub-folder / GridFS prefix; files are served at /api/uploads/<subdir>/<file>. */
  subdir: string;
  upload: multer.Multer;
  /** Removes a stored file from GridFS (and legacy local disk if present); ignores missing files. */
  removeFile: (fileName: string) => Promise<void>;
}

/** Persistent GridFS storage for call recordings and chat screenshots. */
export const createAttachmentStore = (subdir: string): AttachmentStore => {
  const legacyDir = path.join(__dirname, "../../../public/uploads", subdir);

  return {
    subdir,
    upload: multer({
      storage: createGridFsMulterStorage(subdir),
      limits: { fileSize: ATTACHMENT_MAX_BYTES, files: ATTACHMENT_MAX_FILES },
      fileFilter: (_req, file, cb) => {
        if (getAttachmentKind(file)) cb(null, true);
        else cb(new Error(`"${file.originalname}" is not an audio file or image`));
      },
    }),
    removeFile: async (fileName: string) => {
      await Promise.all([
        deleteGridFsFile(subdir, fileName),
        fs.promises.unlink(path.join(legacyDir, path.basename(fileName))).catch(() => undefined),
      ]);
    },
  };
};

/** Full Stack Solutions contacts. */
export const fssAttachmentStore = createAttachmentStore("fss-attachments");
/** Contact list (imported platform leads). */
export const leadAttachmentStore = createAttachmentStore("lead-attachments");
