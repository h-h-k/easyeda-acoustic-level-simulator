import type { SimulationInput } from './universal';
import { prepare } from './universal';

export interface Sampling {
	sampleRateHz?: number;
	sampleCount?: number;
	seed?: number;
	transitionNoiseCounts?: number;
	offsetCounts?: number;
}

function range(x: number, min: number, max: number, label: string, integer = false) {
	if (!Number.isFinite(x) || x < min || x > max || (integer && !Number.isInteger(x)))
		throw new Error(`${label} 需为 ${min}～${max}${integer ? ' 的整数' : ''}`);
	return x;
}

// Deterministic, finite-window diagnostic. The only quantizer in this branch is rounding.
export function sampleAdc(input: SimulationInput, options: Sampling = {}) {
	if (input.outputMode !== 'adc')
		throw new Error('逐点采样需选择 ADC 输出');
	if (input.splDb !== null && (input.spectrum ?? 'tone') !== 'tone')
		throw new Error('逐点采样支持无外声或单频，请切换声谱');
	const fs = range(options.sampleRateHz ?? 48000, 1000, 2e6, '采样率', true);
	const n = range(options.sampleCount ?? 4096, 64, 65536, '采样点数', true);
	const seed = range(options.seed ?? 17, 1, 2147483646, '随机种子', true);
	const offset = range(options.offsetCounts ?? 0, -0.5, 0.5, '阈值偏移');
	const jitter = range(options.transitionNoiseCounts ?? 0, 0, 100, '转换噪声');
	const frequency = input.frequencyHz ?? 1000;
	if (input.splDb !== null && frequency >= fs / 2)
		throw new Error('单频信号必须低于采样率的一半');
	const calc = prepare({ ...input, weighting: 'Z', oversamplingRatio: 1, digitalLowPassHz: undefined, adcNoiseCounts: 0, crest: Math.SQRT2 });
	const r = calc(input.splDb);
	const ref = prepare({ ...input, weighting: 'Z', oversamplingRatio: 1, digitalLowPassHz: undefined, adcNoiseCounts: 0, spectrum: 'tone', frequencyHz: 1000 })(0).outputVrms;
	const vref = input.adcVref ?? 3.3;
	const size = 2 ** (input.adcBits ?? 10);
	const step = vref / size;
	const bias = (input.adcBiasV ?? vref / 2) / step + offset;
	const sigma = Math.hypot(r.estimatedNoiseOutVrms / step, jitter);
	let random = seed;
	const uniform = () => (random = (random * 16807) % 2147483647) / 2147483647;
	const histogram = new Map<number, number>();
	const trace: number[] = [];
	let mean = 0;
	let m2 = 0;
	let railHits = 0;
	let outside = 0;
	let min = size;
	let max = -1;
	for (let i = 0; i < n; i++) {
		const normal = Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
		const x = bias + sigma * normal + Math.SQRT2 * r.outputVrms / step * Math.sin(2 * Math.PI * frequency * i / fs);
		if (x < 0 || x >= size)
			outside++;
		const code = Math.max(0, Math.min(size - 1, Math.round(x)));
		if (!code || code === size - 1)
			railHits++;
		min = Math.min(min, code);
		max = Math.max(max, code);
		histogram.set(code, (histogram.get(code) ?? 0) + 1);
		const delta = code - mean;
		mean += delta / (i + 1);
		m2 += delta * (code - mean);
		if (i < 128)
			trace.push(code);
	}
	const rmsCounts = Math.sqrt(m2 / n);
	const clipped = r.clipped || outside > 0;
	const bins = Array.from({ length: Math.min(32, max - min + 1) }, () => 0);
	for (const [code, count] of histogram)
		bins[Math.floor((code - min) / (max - min + 1) * bins.length)] += count;
	return {
		sampleRateHz: fs,
		sampleCount: n,
		seed,
		offsetCounts: offset,
		transitionNoiseCounts: jitter,
		rmsCounts,
		meanCounts: mean,
		railHits,
		outside,
		clipped,
		min,
		max,
		distinct: histogram.size,
		bins,
		trace,
		readingDbZ: clipped || !rmsCounts ? null : 20 * Math.log10(rmsCounts * step / ref),
		assumptions: ['原始码去直流，按 1 kHz 归一。模拟本底用独立高斯样本近似。', '转换噪声单独填写，不叠加理论量化噪声或 ADC 总噪声。忽略过采样和数字滤波。', '有限窗口内无跳码不能证明无噪声。'],
	};
}
