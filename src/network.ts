import type { Stage } from './universal';
import { resistorGain } from './gain';

interface Pin { name: string; net: string }
interface Raw { props: Record<string, string>; pinInfoMap: Record<string, Pin> }
interface Part { ref: string; model: string; value: string; props: Record<string, string>; pins: Pin[] }
interface Link { ref: string; to: string; value: string }
interface Block { label: string; kind: string; start: string; end: string; params: Stage; parts: string[]; source: string; model: string }
type Specs = Partial<Pick<Stage, 'opAmpNoiseNv' | 'gbwHz' | 'currentNoisePa' | 'stageLimitVrms'>> & { sensitivityMvPa?: number; micSnrDb?: number; adcBits?: number; adcVref?: number };
type Catalog = Record<string, Specs>;
const keys = ['opAmpNoiseNv', 'gbwHz', 'currentNoisePa', 'stageLimitVrms', 'sensitivityMvPa', 'micSnrDb', 'adcBits', 'adcVref'] as const;
// TI 产品页的典型值，仅按完整料号匹配。参数单位 nV/√Hz、Hz。
const ti = new Map<string, Specs>();
for (const suffix of ['', 'D', 'DR', 'DGK', 'DGKR']) {
	ti.set(`OPA1678${suffix}`, { opAmpNoiseNv: 4.5, gbwHz: 16e6 });
	ti.set(`LM358B${suffix}`, { opAmpNoiseNv: 40, gbwHz: 1.2e6 });
}
function specifications(p: Part, library: Catalog) {
	const model = p.model.toUpperCase();
	const vendor = p.props.Manufacturer || '';
	const base = /^(?:TI\b|Texas Instruments\b|德州仪器)/i.test(vendor) ? ti.get(model) : undefined;
	const own = Object.prototype.hasOwnProperty.call(library, model) ? library[model] : undefined;
	const specs: Specs = {};
	const origins: string[] = [];
	for (const k of keys) {
		const prop = String(p.props[k] ?? '').trim();
		const local = own?.[k];
		const val = prop ? Number(prop) : local ?? base?.[k];
		if (val === undefined)
			continue;
		if (!Number.isFinite(val) || val < 0 || (k === 'adcBits' && !Number.isInteger(val)))
			throw new Error(`${p.ref} 的 ${k} 参数无效`);
		specs[k] = val;
		origins.push(`${k} ${prop ? '图纸属性' : local !== undefined ? '本地参数库' : 'TI 手册'}`);
	}
	return { specs, source: origins.join(' · ') };
}
function cap(v: string) {
	const m = /^(\d+(?:\.\d+)?)([pnuµm]?)f?$/i.exec(v.replace(/\s+/g, ''));
	if (!m || (!m[2] && !/f$/i.test(v)))
		return Number.NaN;
	const factor: Record<string, number> = { 'p': 1e-12, 'n': 1e-9, 'u': 1e-6, 'µ': 1e-6, 'μ': 1e-6, 'm': 1e-3, '': 1 };
	return Number(m[1]) * factor[m[2].toLowerCase()];
}
const pole = (r: number, c: number) => 1 / (2 * Math.PI * r * c);
const ohms = (v: string) => resistorGain({ rf: v, rg: '1', topology: 'inverting' }).rfOhm;
const bias = (net: string) => /^(?:VREF\d*|VBIAS\d*|GND\d*|[ADP]GND|0|VSS|VEE|VCC|VDD|BIAS|VMID|VCOM|VIRTUALGND|[+-]?\d+V\d*)$/i.test(net);
function channel(name: string) {
	const n = name.toUpperCase().replace(/^V(IN|OUT)/, '$1').replace(/[\s_()]/g, '').replace(/−/g, '-');
	const out = /^([A-Z]?\d*)V?OUT([A-Z]?\d*)$/.exec(n);
	if (out)
		return { id: out[1] + out[2], role: 'out' };
	const sign = n.match(/[+-]/g);
	if (sign?.length !== 1)
		return;
	const inp = /^([A-Z]?\d*)V?IN([A-Z]?\d*)$/.exec(n.replace(sign[0], ''));
	if (!inp)
		return;
	return { id: inp[1] + inp[2], role: sign[0] === '+' ? 'plus' : 'minus' };
}
export function analyzeNetlist(raw: string, library: Catalog = {}) {
	const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
	if (!data?.components || typeof data.components !== 'object')
		throw new Error('未找到专业版网表器件');
	if (!library || typeof library !== 'object' || Array.isArray(library))
		throw new Error('本地参数库需为型号到参数的 JSON 对象');
	for (const entry of Object.values(library)) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.entries(entry).some(([k, v]) => !keys.includes(k as typeof keys[number]) || typeof v !== 'number' || !Number.isFinite(v)))
			throw new Error('本地参数库字段不正确，请核对型号、字段名和数值单位');
	}
	const parts: Part[] = Object.values(data.components as Record<string, Raw>).filter(c => c?.props?.Designator).map((c) => {
		const props = c.props;
		const model = String(props['Manufacturer Part'] || props.Model || props.Value || '').trim();
		return { ref: String(props.Designator), model, value: String(props.Value || props['阻值'] || props['参数'] || props.Comment || model), props, pins: Object.values(c.pinInfoMap || {}).filter(p => p?.net && p.name != null).map(p => ({ name: String(p.name), net: String(p.net) })) };
	});
	const warnings = new Set<string>();
	const resistors = new Map<string, Link[]>();
	const capacitors = new Map<string, Link[]>();
	const chips = new Map<string, { p: Part; name: string }[]>();
	const mics = new Map<string, Part[]>();
	const amps: { p: Part; id: string; out: string; plus: string; minus: string }[] = [];
	const wired = new Set<string>();
	for (const p of parts) {
		if (/^[RC]\d/i.test(p.ref) && p.pins.length === 2) {
			const map = /^R/i.test(p.ref) ? resistors : capacitors;
			p.pins.forEach(({ net }, i) => {
				const a = map.get(net) ?? [];
				a.push({ ref: p.ref, value: p.value, to: p.pins[1 - i].net });
				map.set(net, a);
			});
			continue;
		}
		if (/^(?:MIC|MK|MICROPHONE)\d/i.test(p.ref) || /麦克风|咪头|microphone/i.test(p.props['LCSC Part Name'] || '')) {
			for (const pin of p.pins) {
				if (!bias(pin.net))
					mics.set(pin.net, [...(mics.get(pin.net) ?? []), p]);
			}
			continue;
		}
		const channels = new Map<string, Map<string, string>>();
		for (const pin of p.pins) {
			if (/^(?:U|IC|A)\d/i.test(p.ref))
				chips.set(pin.net, [...(chips.get(pin.net) ?? []), { p, name: pin.name }]);
			const match = channel(pin.name);
			if (!match)
				continue;
			const group = channels.get(match.id) ?? new Map<string, string>();
			group.set(match.role, group.has(match.role) ? '' : pin.net);
			channels.set(match.id, group);
		}
		for (const [id, g] of channels) {
			const plus = g.get('plus');
			const minus = g.get('minus');
			const out = g.get('out');
			if (plus && minus && out && plus !== minus && plus !== out) {
				amps.push({ p, id, plus, minus, out });
				wired.add(out);
			}
		}
	}
	const rs = (net: string) => resistors.get(net) ?? [];
	const cs = (net: string) => capacitors.get(net) ?? [];
	const reference = (net: string) => bias(net) || amps.some(a => a.out === net && a.minus === net && (bias(a.plus) || rs(a.plus).filter(r => bias(r.to)).length >= 2));
	const blocks: Block[] = [];
	const blocked = new Set<string>();
	const unique = <T>(a: T[]) => a.length === 1 ? a[0] : undefined;
	const getC = (c: Link) => {
		const n = cap(c.value);
		if (!(n > 0))
			throw new Error(`${c.ref} 容值不明`);
		return n;
	};
	for (const { p, id, plus, minus, out } of amps) {
		if (reference(out))
			continue;
		const label = p.ref + (id ? `·${id}` : '');
		const { specs, source } = specifications(p, library);
		const { opAmpNoiseNv, gbwHz, currentNoisePa, stageLimitVrms } = specs;
		const params: Stage = { gainDb: 0, opAmpNoiseNv, gbwHz, currentNoisePa, stageLimitVrms };
		const used: string[] = [];
		let start = plus;
		let kind = '跟随';
		try {
			if (out === minus) {
				if (bias(plus))
					continue;
				const r2 = unique(rs(plus));
				const cg = unique(cs(plus).filter(c => bias(c.to)));
				if (r2 && cg) {
					const cf = unique(cs(r2.to).filter(c => c.to === out));
					const r1 = unique(rs(r2.to).filter(r => r.ref !== r2.ref && !bias(r.to)));
					if (cf && r1) {
						const a = ohms(r1.value);
						const b = ohms(r2.value);
						const c = getC(cf);
						const d = getC(cg);
						kind = 'Sallen-Key';
						start = r1.to;
						used.push(r1.ref, r2.ref, cf.ref, cg.ref);
						params.lowPassHz = 1 / (2 * Math.PI * Math.sqrt(a * b * c * d));
						params.lowPassQ = Math.sqrt(a * b * c * d) / ((a + b) * d);
						params.sourceOhm = a + b;
					}
					else {
						kind = 'RC 跟随';
						start = r2.to;
						used.push(r2.ref, cg.ref);
						params.lowPassHz = pole(ohms(r2.value), getC(cg));
						params.sourceOhm = ohms(r2.value);
					}
				}
			}
			else {
				const rf = unique(rs(minus).filter(r => r.to === out));
				const rg = unique(rs(minus).filter(r => r.to !== out));
				if (!rf || !rg)
					throw new Error('反馈或输入电阻不唯一');
				const non = reference(rg.to);
				if (non && reference(plus))
					continue;
				if (!non && !reference(plus))
					throw new Error('双输入或基准网络不明确');
				const gain = resistorGain({ rf: rf.value, rg: rg.value, topology: non ? 'non-inverting' : 'inverting' });
				params.gainDb = gain.gainDb;
				params.noiseGain = gain.noiseGain;
				params.parallelOhm = gain.rfOhm * gain.rgOhm / (gain.rfOhm + gain.rgOhm);
				used.push(rf.ref, rg.ref);
				start = non ? plus : rg.to;
				kind = non ? '同相' : '反相';
				if (cs(minus).some(c => c.to !== out))
					throw new Error('求和节点存在未建模电容');
				const feedback = cs(minus).filter(c => c.to === out);
				if (feedback.length > 1)
					throw new Error('反馈电容不唯一');
				if (feedback.length === 1) {
					if (non)
						throw new Error('同相反馈含零点，请手动核对');
					params.lowPassHz = pole(gain.rfOhm, getC(feedback[0]));
					used.push(feedback[0].ref);
				}
				const coupling = cs(start).filter(c => !bias(c.to) && c.to !== out && c.to !== minus);
				if (non && coupling.length && !mics.has(start) && !wired.has(start)) {
					const shunt = unique(rs(start).filter(r => reference(r.to)));
					const c = unique(coupling);
					if (!shunt || !c)
						throw new Error('同相耦合与偏置不明确');
					start = c.to;
					params.highPassHz = pole(ohms(shunt.value), getC(c));
					used.push(shunt.ref, c.ref);
				}
				if (!non && !wired.has(start) && !mics.has(start) && coupling.length) {
					const c = unique(coupling);
					if (!c)
						throw new Error('耦合路径不唯一');
					let load = gain.rgOhm;
					for (const shunt of rs(start).filter(x => x.ref !== rg.ref && reference(x.to))) {
						load = 1 / (1 / load + 1 / ohms(shunt.value));
						used.push(shunt.ref);
					}
					start = c.to;
					params.highPassHz = pole(load, getC(c));
					used.push(c.ref);
				}
			}
			if (!reference(start))
				blocks.push({ label, kind, start, end: out, params, parts: used, source, model: p.model });
		}
		catch (e) {
			blocked.add(out);
			warnings.add(`${label} ${(e as Error).message}`);
		}
	}
	const drivers = new Map<string, Block[]>();
	for (const b of blocks)drivers.set(b.end, [...(drivers.get(b.end) ?? []), b]);
	const upstream = new Set(blocks.map(x => x.start));
	const paths = [];
	for (const last of blocks) {
		if (upstream.has(last.end))
			continue;
		const chain = [last];
		const seen = new Set([last.end]);
		let valid = true;
		while (drivers.has(chain[0].start)) {
			const parent = unique(drivers.get(chain[0].start)!);
			if (!parent || seen.has(parent.end)) {
				valid = false;
				break;
			}
			chain.unshift(parent);
			seen.add(parent.end);
		}
		if (!valid || drivers.get(last.end)!.length !== 1 || blocked.has(chain[0].start)) {
			warnings.add(`${last.label} 存在回路、共享驱动或未解析的前级`);
			continue;
		}
		const mic = unique(mics.get(chain[0].start) ?? []);
		if (!mic)
			warnings.add(`${chain[0].start} 上游未识别到唯一咪头，请核对输入及缺失前级`);
		const micInfo = mic ? specifications(mic, library) : undefined;
		const tails: { end: string; stage?: Block }[] = [];
		for (const r of rs(last.end)) {
			if (bias(r.to) || upstream.has(r.to) || amps.some(a => a.minus === r.to))
				continue;
			const c = unique(cs(r.to).filter(x => bias(x.to)));
			if (!c)
				continue;
			try {
				const resistance = ohms(r.value);
				tails.push({ end: r.to, stage: { label: `${r.ref} + ${c.ref}`, kind: 'RC 低通', start: last.end, end: r.to, model: '', parts: [r.ref, c.ref], params: { gainDb: 0, sourceOhm: resistance, lowPassHz: pole(resistance, getC(c)) }, source: '' } });
			}
			catch {
				warnings.add(`${r.ref} 末端 RC 参数不明`);
			}
		}
		if (!tails.length || chips.get(last.end)?.some(x => x.p.ref !== last.label.split('·')[0]))
			tails.push({ end: last.end });
		for (const { end, stage } of tails) {
			const units = stage ? [...chain, stage] : chain;
			if (units.length > 8) {
				warnings.add(`${end} 超过 8 级`);
				continue;
			}
			const loads = (chips.get(end) ?? []).filter(x => x.p.ref !== last.label.split('·')[0]);
			const receiver = unique(loads);
			const target = receiver ? specifications(receiver.p, library) : undefined;
			const adc = !!(target?.specs.adcBits || /^(?:ADC?|AIN)(?:\d|_|$)/i.test(end) || loads.some(x => /(?:^|\/)(?:ADC|AIN)(?:\d|_|$)/i.test(x.name)));
			const { sensitivityMvPa, micSnrDb } = micInfo?.specs ?? {};
			const { adcBits, adcVref } = target?.specs ?? {};
			const input = { ...units[0].params, stages: units.slice(1).map(b => b.params), outputMode: adc ? 'adc' : 'single-ended', sensitivityMvPa, micSnrDb, ...(adc ? { adcBits, adcVref } : {}) };
			const missing: string[] = [];
			if (!mic)
				missing.push('确认输入端');
			if (!sensitivityMvPa)
				missing.push('咪头灵敏度');
			if (micSnrDb === undefined)
				missing.push('咪头信噪比');
			for (const b of chain) {
				if (!b.params.opAmpNoiseNv)
					missing.push(`${b.label} 电压噪声`);
			}
			if (adc && !adcBits)
				missing.push('ADC 位数');
			if (adc && !adcVref)
				missing.push('ADC 参考电压');
			missing.push('输出摆幅');
			const recognition = {
				microphoneIdentified: !!mic,
				receiverIdentified: !!receiver,
				activeStages: chain.length,
				stagesWithVoltageNoise: chain.filter(b => b.params.opAmpNoiseNv).length,
				missingCount: missing.length,
			};
			paths.push({ recognition, start: chain[0].start, end, microphone: mic?.ref ?? '', micModel: mic?.model ?? '', micSource: micInfo?.source ?? '', receiver: receiver ? [receiver.p.ref, receiver.p.model, receiver.name].join(' ') : '', receiverSource: target?.source ?? '', adcCandidate: adc, blocks: units, input, missing, gain: 10 ** (units.reduce((s, b) => s + b.params.gainDb, 0) / 20) });
		}
	}
	if (blocks.length && !paths.length)
		warnings.add('请检查循环连接与输入端');
	if (!paths.length)
		warnings.add('没有唯一可用的放大路径，请核对引脚名称与反馈网络，或手动建模');
	paths.sort((a, b) => Number(!!b.microphone) - Number(!!a.microphone) || Number(b.adcCandidate) - Number(a.adcCandidate) || a.end.localeCompare(b.end));
	return { componentCount: parts.length, paths, warnings: [...warnings] };
}
export async function analyzeSchematic(options: { library?: Catalog } = {}) {
	const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (doc?.documentType !== 1)
		throw new Error('请激活一张原理图图页');
	const file = await eda.sch_ManufactureData.getNetlistFile('signal-analysis', 'JLCEDA' as ESYS_NetlistType);
	if (!file)
		throw new Error('当前原理图未返回网表');
	const text = await file.text();
	const after = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (after?.uuid !== doc.uuid || after?.parentProjectUuid !== doc.parentProjectUuid)
		throw new Error('图页已切换，请重新读取');
	return analyzeNetlist(text, options.library);
}
