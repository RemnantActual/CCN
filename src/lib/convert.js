const { execFile } = require("child_process");
const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const path = require("path");
const { pipeline } = require("stream/promises");
const { Readable } = require("stream");
// FFMPEG_PATH in .env wins: on the phone (Termux) ffmpeg-static has no binary, so it uses Termux's own ffmpeg.
const ffmpegPath = process.env.FFMPEG_PATH || require("ffmpeg-static");
const { lowerChild } = require("./priority");

// Formats we accept as a conversion target, mapped to the ffmpeg args needed
// to produce them. "-vn" strips any video stream for audio-only outputs,
// since ffmpeg would otherwise carry it through and either fail or produce
// something nobody asked for.
const OUTPUT_FORMATS = {
  mp3: { args: ["-vn", "-acodec", "libmp3lame", "-q:a", "2"] },
  wav: { args: ["-vn", "-acodec", "pcm_s16le"] },
  ogg: { args: ["-vn", "-acodec", "libvorbis", "-q:a", "5"] },
  flac: { args: ["-vn", "-acodec", "flac"] },
  m4a: { args: ["-vn", "-acodec", "aac", "-b:a", "192k"] },
  aac: { args: ["-vn", "-acodec", "aac", "-b:a", "192k"] },
  mp4: { args: ["-c:v", "libx264", "-c:a", "aac"] },
  webm: { args: ["-c:v", "libvpx-vp9", "-c:a", "libopus"] },
  mov: { args: ["-c:v", "libx264", "-c:a", "aac"] },
  mkv: { args: ["-c:v", "libx264", "-c:a", "aac"] },
  gif: { args: ["-vf", "fps=12,scale=480:-1:flags=lanczos"] }
};

const OUTPUT_FORMAT_NAMES = Object.keys(OUTPUT_FORMATS);

const MAX_INPUT_BYTES = 200 * 1024 * 1024; // generous for a hobby bot, keeps a runaway upload in check
const MAX_OUTPUT_BYTES = 25 * 1024 * 1024; // Discord's default (non-boosted) upload cap
const FFMPEG_TIMEOUT_MS = 5 * 60 * 1000; // guards against a hung/malformed-input process eating CPU indefinitely

function extensionOf(filename) {
  return path.extname(filename || "").replace(".", "").toLowerCase();
}

async function downloadToFile(url, destPath) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Failed to download the attachment (HTTP ${res.status}).`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(destPath));
}

function runFfmpeg(inputPath, outputPath, toFormat) {
  return new Promise((resolve, reject) => {
    const args = ["-y", "-i", inputPath, ...OUTPUT_FORMATS[toFormat].args, outputPath];
    const child = execFile(ffmpegPath, args, { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (err.killed) return reject(new Error("Conversion took too long and was stopped."));
        // ffmpeg's stderr is verbose; the actual reason is almost always in
        // the last handful of lines, so don't dump the whole thing.
        const tail = stderr
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(-6)
          .join("\n");
        return reject(new Error(tail || err.message));
      }
      resolve();
    });
    lowerChild(child);
  });
}

// Downloads the attachment, converts it, and returns the output file path.
// On any failure, cleans up after itself and throws. On success, the caller
// is responsible for calling cleanup(outputPath) once done with the file.
async function convertAttachment(attachment, toFormat) {
  if (!OUTPUT_FORMATS[toFormat]) {
    throw new Error(`Unsupported target format: ${toFormat}`);
  }
  if (attachment.size > MAX_INPUT_BYTES) {
    throw new Error(
      `File is too large to convert (${(attachment.size / 1024 / 1024).toFixed(1)}MB — limit is ${MAX_INPUT_BYTES / 1024 / 1024}MB).`
    );
  }

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ccn-convert-"));
  const inputExt = extensionOf(attachment.name) || "bin";
  const inputPath = path.join(workDir, `input.${inputExt}`);
  const outputPath = path.join(workDir, `output.${toFormat}`);

  try {
    await downloadToFile(attachment.url, inputPath);
    await runFfmpeg(inputPath, outputPath, toFormat);

    const stat = await fsp.stat(outputPath);
    if (stat.size > MAX_OUTPUT_BYTES) {
      throw new Error(
        `Converted file is too large to send (${(stat.size / 1024 / 1024).toFixed(1)}MB — Discord's limit is ${MAX_OUTPUT_BYTES / 1024 / 1024}MB).`
      );
    }

    return outputPath;
  } catch (err) {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

async function cleanup(outputPath) {
  await fsp.rm(path.dirname(outputPath), { recursive: true, force: true }).catch(() => {});
}

module.exports = { OUTPUT_FORMATS, OUTPUT_FORMAT_NAMES, convertAttachment, cleanup, runFfmpeg, MAX_INPUT_BYTES, MAX_OUTPUT_BYTES };
