// Reads one uploaded clinical document ("file" in a multipart form) into memory: req.file, with the other fields in
// req.body. Too large or more than one file is refused with a plain message.
import multer from 'multer';
import { config } from '../config.js';
import { HttpError } from './http.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.documentMaxMb * 1024 * 1024, files: 1, fields: 5 } }).single('file');

export const takeFile = (req, res) => new Promise((resolve, reject) => upload(req, res, (err) => {
  if (err?.code === 'LIMIT_FILE_SIZE') reject(new HttpError(413, 'FILE_TOO_LARGE', `The file is larger than ${config.documentMaxMb} MB.`, { fields: { file: `Up to ${config.documentMaxMb} MB` } }));
  else if (err) reject(new HttpError(400, 'BAD_UPLOAD', 'Upload one file at a time.'));
  else resolve();
}));
