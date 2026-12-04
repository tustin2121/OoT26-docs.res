#!/usr/bin/env node

import FS from "node:fs";
import PATH from "node:path";

import ffmpeg from "ffmpeg";
import ffprobe from "ffprobe";
import { path as FFMPEG_PATH } from '@ffmpeg-installer/ffmpeg';
import { path as FFPROBE_PATH } from '@ffprobe-installer/ffprobe';

function usage() {
	console.error("Usage: node static-res/scripts/make-thumb.mjs <video> [--format webp] [--percent 25]");
	console.error("Format defaults to webp; percentage defaults to 0 (start of the video).");
}

function parseArgs(argv) {
	const positional = [];
	let format = "webp";
	let percentage = 0;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--format" || arg === "-f") {
			format = argv[++i];
			if (!format) throw new Error("--format requires a value.");
		} else if (arg === "--percent" || arg === "--percentage" || arg === "-p") {
			const value = argv[++i];
			if (value === undefined) throw new Error("--percent requires a value.");
			percentage = Number(value);
		} else if (arg === "--help" || arg === "-h") {
			usage();
			process.exit(0);
		} else if (arg.startsWith("-")) {
			throw new Error(`Unknown option: ${arg}`);
		} else {
			positional.push(arg);
		}
	}
	return { video: positional[0], format, percentage };
}

await (async () => {
	try {
		const { video, format: requestedFormat, percentage } = parseArgs(process.argv.slice(2));
		if (!FS.existsSync(video)) throw new Error(`Video not found: ${PATH.resolve(video)}`);
		if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
			throw new Error("Percentage must be a number from 0 to 100.");
		}
		
		const formatAliases = { jpg: "jpg", jpeg: "jpg" };
		const format = formatAliases[requestedFormat.toLowerCase()] ?? requestedFormat.toLowerCase();
		if (!["webp", "png", "jpg"].includes(format)) {
			throw new Error("Unsupported format. Use webp, png, jpg, or jpeg.");
		}
		
		const videoPath = PATH.resolve(video);
		const duration = await (async()=>{
			if (percentage === 0) return 1;
			const probe = await ffprobe(videoPath, { path: FFPROBE_PATH });
			const stream = probe.streams?.find(x=>x.codec_type === 'video');
			// console.log(stream);
			// if (stream) return stream.duration_ts ?? Number(stream.duration);
			if (stream) return Number(stream.duration);
		})();
		if (!Number.isFinite(duration) || duration <= 0) {
			throw new Error("Could not determine a valid video duration.");
		}
		
		const timestamp = duration * (percentage / 100);
		console.log(timestamp);
		const outputPath = PATH.join(PATH.dirname(videoPath), `${PATH.basename(videoPath, PATH.extname(videoPath))}.${format}`);
		
		const media = await ffmpeg(videoPath, { 
			overwrite: true, 
			ffmpegPath: FFMPEG_PATH,
			ffprobePath: FFPROBE_PATH,
		});
		media
			.setDisableAudio()
			.setVideoStartTime(`${timestamp}`)
			// .setVideoDuration(0.001)
			.addCommand("-frames:v", "1");

		await media.save(outputPath);
		console.log(`Wrote ${outputPath}`);
	} catch (error) {
		console.error(`Error: ${error.message}`, error);
		usage();
		process.exit(1);
	}
})();
