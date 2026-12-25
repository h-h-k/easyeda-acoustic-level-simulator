function numberInRange(value: unknown, name: string, min: number, max: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
		throw new Error(`${name} 必须是 ${min} 到 ${max} 之间的有限数值`);
	}
	return value;
}

export function resistorGain(input: { rf: string; rg: string; topology: 'inverting' | 'non-inverting' }) {
	function ohms(label: string) {
		const value = String(label).trim().replace(/\s+/g, '').replace(/(?:ohms?|Ω|Ω)$/i, '');
		const match = /^(\d+(?:\.\d+)?)(?:([kKMRr])(\d*))?$/.exec(value);
		if (!match || (match[3] && match[1].includes('.')))
			throw new Error(`无法识别阻值 ${label}，示例 10kΩ、4K7、1M`);
		const result = Number(match[1] + (match[3] ? `.${match[3]}` : '')) * (match[2] === 'M' ? 1e6 : /k/i.test(match[2]) ? 1000 : 1);
		return numberInRange(result, '电阻 Ω', 0.001, 1e12);
	}
	if (!['inverting', 'non-inverting'].includes(input?.topology))
		throw new Error('请选择反相或同相放大');
	const rfOhm = ohms(input.rf);
	const rgOhm = ohms(input.rg);
	const gainLinear = rfOhm / rgOhm + (input.topology === 'inverting' ? 0 : 1);
	return { rfOhm, rgOhm, gainLinear, gainDb: 20 * Math.log10(gainLinear), noiseGain: 1 + rfOhm / rgOhm };
}
