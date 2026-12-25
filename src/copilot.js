import { resistorGain, sample, simulate, sweep } from './noise-api';

async function query(method, input) {
	const reply = await globalThis.eda.sys_MessageBus.rpcCallPublic('noise-level-simulator.v2.3.2', { method, input }, 15000);
	if (!reply?.ok)
		throw new Error(reply?.error || '请打开已安装的扩展并限时允许读图');
	return reply.result;
}
export async function run(request, profile) {
	if (!request)
		throw new Error('请通过 input_files.request 传入请求 JSON');
	const data = JSON.parse(request);
	if (profile !== undefined) {
		if (!['simulate', 'sweep', 'sampleAdc'].includes(data.method) || data.input?.profile !== undefined)
			throw new Error('仅模拟请求可指定一份本地方案');
		data.input = { ...data.input, profile: JSON.parse(profile.replace(/^\uFEFF/, '')) };
	}
	const { method, input, mapping } = data;
	if (method === 'analyzeSchematic' || method === 'getSchematicComponents')
		return query(method, input);
	if (method === 'sampleAdc')
		return sample(input);
	if (method === 'resistorGain')
		return resistorGain(input);
	if (method !== 'simulate' && method !== 'sweep')
		throw new Error('未知的声级模拟方法');
	let gain;
	if (mapping) {
		const parts = await query('getSchematicComponents');
		const lookup = (ref) => {
			const rows = parts.filter(p => p.reference === ref);
			if (rows.length !== 1 || !/^R(?:\d|[A-Z_\-].*\d)/i.test(ref))
				throw new Error(`当前图页找不到唯一电阻 ${ref}`);
			return rows[0].value;
		};
		if (mapping.rf === mapping.rg || 'gainDb' in input)
			throw new Error('请选择不同电阻，映射时请省略 gainDb');
		gain = resistorGain({ rf: lookup(mapping.rf), rg: lookup(mapping.rg), topology: mapping.topology });
		input.gainDb = gain.gainDb;
		input.noiseGain ??= gain.noiseGain;
		input.parallelOhm ??= gain.rfOhm * gain.rgOhm / (gain.rfOhm + gain.rgOhm);
	}
	const result = method === 'sweep' ? sweep(input) : simulate(input);
	return gain ? { mapping, gain, result } : result;
}
