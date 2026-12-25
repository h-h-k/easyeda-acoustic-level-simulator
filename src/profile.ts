import type { SimulationInput } from './universal';

type Calibration = Pick<SimulationInput, 'measuredNoiseMv' | 'referenceSplDb' | 'referenceMv'>;
type Guard = Partial<Pick<SimulationInput, 'gainDb' | 'outputMode' | 'adcBits' | 'adcVref'>>;
export type Profile = { version: 2; input: SimulationInput } | ({ version: 2; calibration: Calibration } & Guard);

const stageKeys = ['gainDb', 'noiseGain', 'parallelOhm', 'opAmpNoiseNv', 'currentNoisePa', 'sourceOhm', 'flickerHz', 'gbwHz', 'highPassHz', 'lowPassHz', 'lowPassQ', 'stageLimitVrms'];
const calKeys = ['measuredNoiseMv', 'referenceSplDb', 'referenceMv'];
const mainKeys = [...stageKeys, ...calKeys, 'splDb', 'sensitivityMvPa', 'micSnrDb', 'maxOutputVrms', 'outputMode', 'bandwidthHz', 'noiseMinHz', 'adcBits', 'adcVref', 'adcBiasV', 'adcNoiseCounts', 'oversamplingRatio', 'digitalLowPassHz', 'temperatureC', 'weighting', 'snrWeighting', 'spectrum', 'bands', 'micResponse', 'frequencyHz', 'minHz', 'maxHz', 'crest', 'micAopDb', 'stages'];

function keys(data: object, allowed: string[]) {
	if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(k => !allowed.includes(k)))
		throw new Error('方案格式不正确或包含不支持的字段');
}

// 只接受本次请求里的数据对象，不查找路径，不缓存输入。
export function resolveProfile(input: Partial<SimulationInput>, profile?: Profile): SimulationInput {
	if (profile === undefined)
		return input as SimulationInput;
	if (profile?.version !== 2)
		throw new Error('配置格式不正确，请使用版本 2 的 JSON');
	if ('input' in profile) {
		keys(profile, ['version', 'input']);
		keys(input, ['splDb']);
		const p = profile.input;
		keys(p, mainKeys);
		if (p.stages !== undefined) {
			if (!Array.isArray(p.stages) || p.stages.length > 7)
				throw new Error('放大级格式不正确');
			for (const stage of p.stages)
				keys(stage, stageKeys);
		}
		return { ...p, ...input };
	}
	keys(profile, ['version', 'calibration', 'gainDb', 'outputMode', 'adcVref', 'adcBits']);
	const cal = profile.calibration;
	keys(cal, calKeys);
	if (!Object.keys(cal).length || !Object.values(cal).every(Number.isFinite))
		throw new Error('请填写有效的校准数据');
	if (calKeys.some(k => input[k as keyof SimulationInput] !== undefined))
		throw new Error('请只提供一组校准数据');
	if (profile.gainDb !== undefined) {
		const total = (input.stages ?? []).reduce((g, s) => g + s.gainDb, input.gainDb ?? Number.NaN);
		if (!Number.isFinite(profile.gainDb) || !Number.isFinite(total) || Math.abs(total - profile.gainDb) > 0.01)
			throw new Error('校准文件与当前总增益不匹配');
	}
	if ((profile.outputMode !== undefined && profile.outputMode !== input.outputMode)
		|| (profile.adcBits !== undefined && (input.outputMode !== 'adc' || profile.adcBits !== (input.adcBits ?? 10)))
		|| (profile.adcVref !== undefined && (input.outputMode !== 'adc' || profile.adcVref !== (input.adcVref ?? 3.3)))) {
		throw new Error('校准文件与输出方式或 ADC 设置不匹配');
	}
	return { ...input, ...cal } as SimulationInput;
}
