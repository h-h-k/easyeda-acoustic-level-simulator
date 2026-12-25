import { mkdir, readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { build } from 'esbuild';

async function buildPanel() {
	await mkdir('build/dist', { recursive: true });
	await writeFile('build/dist/noise-rpc.js', await readFile('src/rpc.txt'));
	const api = await build({ entryPoints: ['src/copilot.js'], bundle: true, format: 'iife', globalName: 'noiseCopilot', write: false, charset: 'utf8', target: 'es2020' });
	await writeFile('build/dist/noise-copilot.js', `${api.outputFiles[0].text}\nreturn await noiseCopilot.run(inputs.request, inputs.profile);\n`);
	const html = await readFile('src/panel.html', 'utf8');
	const out = await build({ entryPoints: ['src/panel.js'], bundle: true, format: 'iife', write: false, charset: 'utf8', target: 'es2020' });
	await writeFile('iframe/index.html', html.replace('/* BUNDLE */', () => out.outputFiles[0].text));
}
buildPanel().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
