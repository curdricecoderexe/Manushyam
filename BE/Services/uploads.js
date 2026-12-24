const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");
const { getEnv } = require("../Config/runtime");
const { AppError } = require("../Utils/AppError");

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const FOLDERS = ["products", "content"];
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" };

// Identify the real file type from its first bytes; the client-sent MIME type is only a hint.
// SVG and GIF are deliberately not accepted (SVG can carry script).
function sniffImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  const brand = buf.toString("ascii", 4, 12);
  if (brand === "ftypavif" || brand === "ftypavis") return "image/avif";
  return null;
}

// Where uploads live on the server's disk. Back this folder up together with the database.
function uploadRoot(env = getEnv()) {
  return path.resolve(env.UPLOAD_DIR || path.join(__dirname, "..", "uploads"));
}

// Images are stored on the API server and served at /uploads/<folder>/<random name>.<ext>.
// The name is random (never the client's file name) and the extension comes from the sniffed type,
// so an upload can't overwrite another file or be served as anything but an image.
async function uploadImage({ buffer, declaredType, folder = "products" }) {
  if (!buffer?.length) throw AppError.badRequest("Choose an image to upload");
  if (buffer.length > MAX_IMAGE_BYTES) throw new AppError(413, "PAYLOAD_TOO_LARGE", "Images must be 5 MB or smaller");
  const type = sniffImageType(buffer);
  if (!type) throw AppError.badRequest("Upload a JPEG, PNG, WebP or AVIF image");
  if (declaredType && declaredType !== type) throw AppError.badRequest("The file’s contents don’t match its type");

  const dir = FOLDERS.includes(folder) ? folder : "products";
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(8).toString("hex")}.${EXT[type]}`;
  const target = path.join(uploadRoot(), dir);
  try {
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(path.join(target, name), buffer, { flag: "wx", mode: 0o644 });
  } catch {
    throw new AppError(500, "UPLOAD_FAILED", "The image couldn’t be saved. Please try again.");
  }
  return { url: `/uploads/${dir}/${name}`, bytes: buffer.length, format: EXT[type] };
}

module.exports = { uploadImage, sniffImageType, uploadRoot, MAX_IMAGE_BYTES };
