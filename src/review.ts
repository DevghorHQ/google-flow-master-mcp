// Contact-sheet QA for downloaded clips. Idea adapted from Mitanshp5/Google-Flow_MCP's
// extractVideoContactSheet (MIT). Uses the user's own ffmpeg/ffprobe; spends no credits.
import { execFile } from "node:child_process";
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { FlowError } from "./errors.js";

const run = promisify(execFile);

export interface VideoReview {
  file: string;
  contactSheet: string;
  durationSeconds: number;
  width?: number;
  height?: number;
  aspect?: string;
  frames: number;
  pngBase64: string;
}

function ratio(width: number, height: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const g = gcd(width, height) || 1;
  return `${width / g}:${height / g}`;
}

export function frameTimes(duration: number, count: number): number[] {
  if (!(duration > 0) || count < 1) return [];
  const step = duration / (count + 1);
  return Array.from({ length: count }, (_, index) => Number((step * (index + 1)).toFixed(3)));
}

export async function reviewVideo(file: string, outputDirectory?: string, columns = 4, rows = 2): Promise<VideoReview> {
  if (!path.isAbsolute(file)) throw new FlowError("validation_error", "file must be an absolute path.");
  await stat(file).catch(() => {
    throw new FlowError("validation_error", `File not found: ${file}`);
  });
  let probe: { streams?: Array<{ width?: number; height?: number; codec_type?: string }>; format?: { duration?: string } };
  try {
    const { stdout } = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
    probe = JSON.parse(stdout) as typeof probe;
  } catch {
    throw new FlowError("review_failed", "ffprobe/ffmpeg was not found or could not read the file.", ["Install FFmpeg and make sure ffmpeg and ffprobe are on PATH."]);
  }
  const video = probe.streams?.find((stream) => stream.codec_type === "video");
  const duration = Number(probe.format?.duration ?? 0);
  const count = Math.max(1, Math.min(16, columns * rows));
  const times = frameTimes(duration, count);
  const outDir = outputDirectory ? path.resolve(outputDirectory) : path.dirname(file);
  await mkdir(outDir, { recursive: true });
  const sheet = path.join(outDir, `${path.parse(file).name}.contact-sheet.png`);
  const fps = duration > 0 ? count / duration : 1;
  try {
    await run("ffmpeg", [
      "-y", "-v", "error", "-i", file,
      "-vf", `fps=${fps.toFixed(5)},scale=320:-2,tile=${columns}x${rows}:padding=4:margin=4`,
      "-frames:v", "1", sheet,
    ]);
  } catch (error) {
    throw new FlowError("review_failed", `ffmpeg could not build the contact sheet: ${(error as Error).message}`);
  }
  const png = await readFile(sheet);
  return {
    file,
    contactSheet: sheet,
    durationSeconds: Number(duration.toFixed(3)),
    frames: times.length,
    pngBase64: png.toString("base64"),
    ...(video?.width && video.height ? { width: video.width, height: video.height, aspect: ratio(video.width, video.height) } : {}),
  };
}
