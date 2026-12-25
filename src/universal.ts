export interface Stage {
	gainDb: number;
	noiseGain?: number;
	parallelOhm?: number;
	opAmpNoiseNv?: number;
	currentNoisePa?: number;
	sourceOhm?: number;
	flickerHz?: number;
	gbwHz?: number;
	highPassHz?: number;
	lowPassHz?: number;
	lowPassQ?: number;
	stageLimitVrms?: number;
}
export interface SimulationInput extends Stage {
	splDb: number | null;
	sensitivityMvPa: number;
	micSnrDb: number;
	maxOutputVrms: number;
	outputMode: 'single-ended' | 'differential' | 'adc';
	bandwidthHz?: number;
	noiseMinHz?: number;
	adcBits?: number;
	adcVref?: number;
	adcBiasV?: number;
	adcNoiseCounts?: number;
	oversamplingRatio?: number;
	digitalLowPassHz?: number;
	temperatureC?: number;
	weighting?: 'A' | 'C' | 'Z';
	snrWeighting?: 'A' | 'Z';
	spectrum?: 'tone' | 'pink' | 'white' | 'custom';
	bands?: number[][];
	micResponse?: number[][];
	frequencyHz?: number;
	minHz?: number;
	maxHz?: number;
	crest?: number;
	micAopDb?: number;
	stages?: Stage[];
	measuredNoiseMv?: number;
	referenceSplDb?: number;
	referenceMv?: number;
}
const db = (ratio: number) => 20 * Math.log10(ratio);
const amp = (v: number) => 10 ** (v / 20);
function check(v: number, min: number, max: number, name: string) {
	if (!Number.isFinite(v) || v < min || v > max)
		throw new Error(`${name} 需要 ${min}～${max}`);
	return v;
}
function table(data: number[][], label: string) {
	if (!Array.isArray(data) || !data.length || data.length > 512)
		throw new Error(`${label} 需要 1～512 行`);
	let last = 0;
	for (const row of data) {
		if (!Array.isArray(row) || row.length !== 2 || row[0] <= last)
			throw new Error(`${label} 每行填写频率和 dB，按频率递增`);
		last = check(row[0], 1, 100000, '频率 Hz');
		check(row[1], -200, 200, '幅度 dB');
	}
	return data;
}
function interpolate(rows: number[][], f: number) {
	const i = rows.findIndex(row => row[0] >= f);
	if (i <= 0)
		return rows[i === 0 ? 0 : rows.length - 1][1];
	const [a, u] = rows[i - 1];
	const [b, v] = rows[i];
	return u + (v - u) * Math.log(f / a) / Math.log(b / a);
}
function curve(f: number, mode: string) {
	if (mode === 'Z')
		return 1;
	const p = f * f;
	const c = p / (p + 20.599 ** 2) / (1 + p / 12194.217 ** 2);
	return mode === 'C' ? c : c * p / Math.sqrt((p + 107.653 ** 2) * (p + 737.862 ** 2));
}
function stageModel(stage: Stage, kelvin: number) {
	const gain = amp(check(stage.gainDb, -60, 120, '增益 dB'));
	const ng = check(stage.noiseGain ?? Math.max(1, gain), 1, 1e7, '噪声增益');
	const r = check(stage.parallelOhm ?? 0, 0, 1e10, '反馈并联阻值');
	const rs = check(stage.sourceOhm ?? 0, 0, 1e10, '同相端源电阻');
	const corner = check(stage.flickerHz ?? 0, 0, 1e7, '电压噪声拐点');
	const thermal = 4 * 1.380649e-23 * kelvin * (r + rs);
	const current = check(stage.currentNoisePa ?? 0, 0, 1e6, '电流噪声') * 1e-12;
	const en = check(stage.opAmpNoiseNv ?? 0, 0, 1e5, '电压噪声') * 1e-9;
	const hp = check(stage.highPassHz ?? 0, 0, 1e7, '高通频率');
	const lp = check(stage.lowPassHz ?? 0, 0, 1e9, '低通频率');
	const q = check(stage.lowPassQ ?? 0, 0, 100, '二阶低通 Q');
	if (q && !lp)
		throw new Error('二阶低通需要填写固有频率');
	const filter = (f: number) => !lp ? 1 : q ? (1 - (f / lp) ** 2) ** 2 + (f / lp / q) ** 2 : 1 + (f / lp) ** 2;
	const gbw = check(stage.gbwHz ?? 0, 0, 1e11, '增益带宽积');
	const limit = stage.stageLimitVrms === undefined ? Infinity : check(stage.stageLimitVrms, 1e-6, 1000, '级输出上限');
	return { gain, limit, nv2: (f: number) => (thermal + en ** 2 * (1 + corner / f) + current ** 2 * (r ** 2 + rs ** 2)) * ng ** 2, response: (f: number) => 1 / ((1 + (hp / f) ** 2) * filter(f) * (gbw ? 1 + (f * ng / gbw) ** 2 : 1)) };
}
export function prepare(input: Omit<SimulationInput, 'splDb'>) {
	const { spectrum = 'tone', frequencyHz = 1000, minHz = 20, maxHz = 20000, weighting = 'Z', snrWeighting = 'Z', outputMode } = input;
	if (!['tone', 'pink', 'white', 'custom'].includes(spectrum) || !['Z', 'A', 'C'].includes(weighting) || !['A', 'Z'].includes(snrWeighting))
		throw new Error('声谱或计权无效');
	if (!['single-ended', 'differential', 'adc'].includes(outputMode))
		throw new Error('outputMode 无效');
	check(frequencyHz, 1, 100000, '频率');
	check(minHz, 1, 99999, '频谱下限');
	check(maxHz, 2, 100000, '频谱上限');
	if (maxHz <= minHz)
		throw new Error('频谱上限必须大于下限');
	const bw = check(input.bandwidthHz ?? 20000, 1, 1e6, '白噪声积分带宽');
	const sensitivity = check(input.sensitivityMvPa, 0.001, 1000, '灵敏度') / 1000;
	const noiseFloorDbSpl = 94 - check(input.micSnrDb, 0, 120, '信噪比');
	const temp = check(input.temperatureC ?? 25, -100, 200, '温度') + 273.15;
	const crest = check(input.crest ?? (spectrum === 'tone' ? Math.SQRT2 : 4), 1, 20, '峰值系数');
	const aop = input.micAopDb === undefined ? Infinity : check(input.micAopDb, 20, 200, '咪头过载声级');
	const adc = outputMode === 'adc';
	const vref = adc ? check(input.adcVref ?? 3.3, 0.01, 100, 'ADC 参考电压') : 0;
	const bits = adc ? check(input.adcBits ?? 10, 2, 32, 'ADC 位数') : 0;
	if (!Number.isInteger(bits))
		throw new Error('ADC 位数必须是整数');
	const bias = adc ? check(input.adcBiasV ?? vref / 2, 0, vref, 'ADC 偏置') : 0;
	if (adc && (bias === 0 || bias === vref))
		throw new Error('ADC 偏置须在电源轨之间');
	const lsb = vref / 2 ** bits;
	const quant = adc ? lsb * check(input.adcNoiseCounts ?? 1 / Math.sqrt(12), 0, 1e7, 'ADC 噪声码数') : 0;
	// OSR refers to the original analog integration ceiling, independent of the digital passband.
	const osr = adc ? check(input.oversamplingRatio ?? 1, 1, 65536, '过采样倍数') : 1;
	if (!Number.isInteger(osr))
		throw new Error('过采样倍数必须是整数');
	const cutoff = adc && input.digitalLowPassHz !== undefined ? check(input.digitalLowPassHz, 1000, bw, '数字低通频率') : bw;
	const filtered = cutoff < bw;
	const peakLimit = check(input.maxOutputVrms, 0.001, 100, '线性上限') * Math.SQRT2;
	const adcPeak = adc ? Math.min(bias, vref - bias) : Infinity;
	const limit = Math.min(peakLimit, adcPeak) / crest;
	const diff = outputMode === 'differential' ? 2 : 1;
	if (input.stages !== undefined && (!Array.isArray(input.stages) || input.stages.length > 7))
		throw new Error('最多可追加 7 级');
	const stages = [input, ...(input.stages ?? [])];
	const chain = stages.map(s => stageModel(s, temp));
	const flicker = stages.some(s => s.flickerHz && s.opAmpNoiseNv);
	const low = check(input.noiseMinHz ?? (flicker ? 1 : 0), 0, bw, '噪声下限');
	if (low >= bw || (flicker && low < 0.001))
		throw new Error('噪声下限须低于积分上限，启用 1/f 时下限至少 0.001 Hz');
	if (cutoff <= low)
		throw new Error('数字低通必须高于积分下限');
	const gainLinear = chain.reduce((g, s) => g * s.gain, 1);
	if (gainLinear < 1e-6 || gainLinear > 1e9)
		throw new Error('总增益须在 −120 至 180 dB 之间');
	const w = (f: number) => (curve(f, weighting) / curve(1000, weighting)) ** 2;
	const nodes = chain.map(() => ({ sig: 0, mic: 0, elec: 0 }));
	let micSig = 0;
	let weightedSig = 0;
	let norm = 0;
	let reference = 1;
	for (const s of chain)
		reference *= s.gain * Math.sqrt(s.response(1000));
	const count = 128;
	const points = spectrum === 'custom' ? table(input.bands ?? [], '声谱') : undefined;
	const response = input.micResponse === undefined ? undefined : table(input.micResponse, '咪头频响');
	const anchor = response ? interpolate(response, 1000) : 0;
	const signalBins = points?.length ?? (spectrum === 'tone' ? 1 : count);
	for (let i = 0; i < signalBins; i++) {
		const f = points ? points[i][0] : spectrum === 'tone' ? frequencyHz : minHz * (maxHz / minHz) ** ((i + 0.5) / count);
		let power = points ? amp(points[i][1]) ** 2 : spectrum === 'white' ? f : 1;
		norm += power;
		if (response)
			power *= amp(interpolate(response, f) - anchor) ** 2;
		micSig += power;
		for (const [j, s] of chain.entries()) {
			power *= s.gain ** 2 * s.response(f);
			nodes[j].sig += power;
		}
		if (!filtered || f <= cutoff)
			weightedSig += power * w(f);
	}
	let weightedMic = 0;
	let weightedElec = 0;
	let noiseNorm = 0;
	let qWeight = 0;
	// Log bins and logarithmic mean integrate both constant and 1/f densities.
	const edge = (i: number) => low ? low * (bw / low) ** (i / count) : bw * (i / count) ** 2;
	for (let i = 0; i < count; i++) {
		const lo = edge(i);
		const hi = edge(i + 1);
		const f = low ? (hi - lo) / Math.log(hi / lo) : (hi + lo) / 2;
		const width = (hi - lo) * count / (bw - low);
		// Split the bin at the ideal filter edge. Keep unfiltered nodes for clipping.
		const pass = Math.max(0, Math.min(hi, cutoff) - lo) / (hi - lo);
		const wf = w(f) * pass;
		qWeight += wf * width / count;
		noiseNorm += width * (curve(f, snrWeighting) / curve(1000, snrWeighting)) ** 2;
		let mic = width;
		let elec = 0;
		for (const [j, s] of chain.entries()) {
			const h = s.response(f);
			mic *= s.gain ** 2 * h;
			elec = (elec * s.gain ** 2 + width * s.nv2(f)) * h;
			nodes[j].mic += mic;
			nodes[j].elec += elec;
		}
		weightedMic += wf * mic;
		weightedElec += wf * elec;
	}
	const last = nodes[nodes.length - 1];
	if (reference < 1e-14 || !Number.isFinite(reference) || last.sig <= 0 || !Number.isFinite(last.sig))
		throw new Error('级联增益或 1 kHz 衰减超出可计算范围');
	const measured = input.measuredNoiseMv === undefined ? undefined : check(input.measuredNoiseMv, 1e-9, 1e5, '实测本底 mV') / 1000;
	const calibrated = input.referenceMv !== undefined || input.referenceSplDb !== undefined;
	let effective = sensitivity;
	if (calibrated) {
		const ref = check(input.referenceMv!, 1e-9, 1e5, '校准总输出 mV') / 1000;
		const spl = check(input.referenceSplDb!, 0, 160, '校准声级');
		if (ref <= (measured ?? 0) || ref * Math.SQRT2 >= Math.min(peakLimit, adcPeak) || spl >= aop)
			throw new Error('校准输出须高于本底，且校准点不可过载');
		effective = Math.sqrt(ref ** 2 - (measured ?? 0) ** 2) / (20e-6 * amp(spl) * reference * diff);
	}
	if (calibrated) {
		let refSignal = effective * 20e-6 * amp(input.referenceSplDb!);
		for (const [i, stage] of chain.entries()) {
			refSignal *= stage.gain * Math.sqrt(stage.response(1000));
			if (refSignal >= stage.limit)
				throw new Error(`校准点超出第 ${i + 1} 级线性上限`);
		}
	}
	const micPower = (20e-6 * amp(noiseFloorDbSpl) * effective) ** 2 / noiseNorm;
	const elecPower = (bw - low) / count;
	const micNoise = Math.sqrt(last.mic * micPower) * diff;
	const ampNoise = Math.sqrt(last.elec * elecPower) * diff;
	const estimatedNoiseOutVrms = measured ?? Math.hypot(micNoise, ampNoise);
	const weightedNoise = measured === undefined ? Math.sqrt(weightedMic * micPower + weightedElec * elecPower) * diff : measured * Math.sqrt(qWeight);
	// The entered ADC noise is the RMS over the configured base integration band.
	const adcWeight = qWeight / osr;
	const adcNoise = quant * Math.sqrt(adcWeight);
	const floor = Math.hypot(weightedNoise, adcNoise);
	const refV = 20e-6 * effective * reference * diff;
	const systemFloorDbSpl = db(floor / refV);
	const adcLimited = adc && estimatedNoiseOutVrms < 0.5 * lsb && input.adcNoiseCounts === undefined;
	const comparison = adc && input.adcNoiseCounts === undefined
		? [...new Set([8, 10, 12, 14, 16, bits])].sort((a, b) => a - b).map((n) => {
				const step = vref / 2 ** n;
				const rms = step * (1 / Math.sqrt(12)) * Math.sqrt(adcWeight);
				return { bits: n, floorDb: db(Math.hypot(weightedNoise, rms) / refV), lowSignal: estimatedNoiseOutVrms < step / 2 };
			})
		: [];
	const components = measured === undefined
		? { mic: Math.sqrt(weightedMic * micPower) * diff, electronics: Math.sqrt(weightedElec * elecPower) * diff, measured: 0, adc: adcNoise }
		: { mic: 0, electronics: 0, measured: weightedNoise, adc: adcNoise };
	const contributions = Object.entries(components).filter(([, rms]) => rms > 0).map(([source, rms]) => ({ source, vrms: rms, percent: 100 * (rms / floor) ** 2, equivalentDb: db(rms / refV) })).sort((a, b) => b.percent - a.percent);
	const diagnostics = {
		analogFloorDb: db(weightedNoise / refV),
		analogInputLsb: adc ? estimatedNoiseOutVrms / lsb : null,
		lowSignal: adcLimited,
		oversamplingRatio: osr,
		digitalLowPassHz: filtered ? cutoff : null,
		contributions,
		comparison,
	};
	const signalGain = Math.sqrt(last.sig / norm) * diff;
	const weightedGain = Math.sqrt(weightedSig / norm) * diff;
	if ((!filtered && weightedGain <= 0) || !Number.isFinite(weightedGain) || !Number.isFinite(systemFloorDbSpl))
		throw new Error('响应超出有效范围，请检查增益与滤波参数');
	const ceiling = (lim: number, noise: number, gain: number) => noise >= lim ? -Infinity : db(Math.sqrt(lim ** 2 - noise ** 2) / (20e-6 * effective * gain));
	let clip = ceiling(limit, estimatedNoiseOutVrms, signalGain);
	let limitingNode = adcPeak < peakLimit ? 'ADC' : '输出端';
	for (const [i, s] of chain.entries()) {
		if (!Number.isFinite(s.limit))
			continue;
		const node = nodes[i];
		const v = ceiling(s.limit * Math.SQRT2 / crest, Math.sqrt(node.mic * micPower + node.elec * elecPower), Math.sqrt(node.sig / norm));
		if (v < clip) {
			clip = v;
			limitingNode = `第 ${i + 1} 级`;
		}
	}
	const micLimit = aop + db(Math.SQRT2 / crest);
	if (micLimit < clip) {
		clip = micLimit;
		limitingNode = '咪头';
	}
	const warnings: string[] = [];
	for (const [i, s] of stages.entries()) {
		if (s.currentNoisePa && !s.parallelOhm && !s.sourceOhm)
			warnings.push(`第 ${i + 1} 级未提供阻抗，未折算电流噪声。`);
		if (!s.opAmpNoiseNv && !measured)
			warnings.push(`第 ${i + 1} 级运放电压噪声为 0，暂未计入该项。`);
	}
	if (calibrated && measured === undefined)
		warnings.push('未提供本底，校准点按高信噪比处理。');
	if (calibrated && measured !== undefined && input.referenceMv! < 3.1623 * input.measuredNoiseMv!)
		warnings.push('参考点距本底不足 10 dB，校准结果对噪声敏感。');
	if (measured !== undefined && weighting !== 'Z')
		warnings.push('实测本底缺少频谱，按白噪声计权。');
	if (filtered && !weightedGain)
		warnings.push('信号在数字低通通带外，示值只含底噪。削顶仍按滤波前判断。');
	if (adcLimited)
		warnings.push('模拟本底低于半个 LSB，量化白噪声近似可能失准。');
	const clipSplDb = Number.isFinite(clip) ? clip : null;
	return (splDb: number | null) => {
		const pressurePaRms = splDb === null ? 0 : 20e-6 * amp(check(splDb, 0, 160, 'splDb'));
		const nominal = pressurePaRms * effective;
		const micVrms = nominal * Math.sqrt(micSig / norm);
		const outputVrms = nominal * signalGain;
		const outputVpeak = outputVrms * crest;
		const totalVrms = Math.hypot(outputVrms, estimatedNoiseOutVrms);
		const clipped = clipSplDb === null || (splDb !== null && splDb >= clipSplDb);
		const weightedSignal = nominal * weightedGain;
		const headroomDb = Math.min(db(limit / totalVrms), ...chain.map((s, i) => {
			const n = nodes[i];
			return db(s.limit * Math.SQRT2 / crest / Math.sqrt(nominal ** 2 * n.sig / norm + n.mic * micPower + n.elec * elecPower));
		}), splDb === null ? Infinity : micLimit - splDb);
		return {
			input: { ...input, splDb },
			pressurePaRms,
			micVrms,
			gainLinear,
			outputVrms,
			outputVpeak,
			outputVpp: 2 * outputVpeak,
			noiseFloorDbSpl,
			estimatedNoiseOutVrms,
			totalVrms,
			systemFloorDbSpl,
			estimatedSplDb: clipped ? null : db(Math.hypot(weightedSignal, floor) / refV),
			headroomDb,
			clipped,
			belowFloor: weightedSignal <= floor,
			linearLimitVrms: limit,
			clipSplDb,
			adcRmsCounts: adc && !clipped ? totalVrms / lsb : null,
			limitingNode,
			weighting,
			crest,
			effectiveMvPa: effective * 1000,
			calibrated,
			signalGain,
			responseDb: weightedGain ? db(weightedGain / (reference * diff)) : null,
			diagnostics,
			warnings,
			noiseMinHz: low,
			noise: { micVrms: micNoise, electronicsVrms: ampNoise, adcVrms: quant, measuredVrms: measured ?? null },
			assumptions: ['声压参考 20 μPa，示值按 1 kHz 归一。白噪声功率独立。', '差分两臂等幅反相。超限电压为线性需求。'],
		};
	};
}
