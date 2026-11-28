/* graphs1090-ui
 *
 * Reads the JSON written by graphs1090-ui.py (data/*.json) and draws every
 * graph with uPlot. Data comes in resolution tiers matching the collectd
 * RRAs; the finest tier that covers the selected range is used, so zooming
 * into older data switches to finer data wherever the database still has it.
 */
(function () {
	'use strict';

	var DATA_URL = 'data/';
	var DAY = 86400;

	var PRESET_GROUPS = [
		['Recent', [['1h', 'Last hour'], ['3h', 'Last 3 hours'], ['6h', 'Last 6 hours'], ['12h', 'Last 12 hours'], ['24h', 'Last 24 hours'], ['48h', 'Last 48 hours']]],
		['Days & weeks', [['7d', 'Last 7 days'], ['14d', 'Last 14 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']]],
		['Long term', [['6mo', 'Last 6 months'], ['1y', 'Last year'], ['2y', 'Last 2 years'], ['3y', 'Last 3 years'], ['5y', 'Last 5 years'], ['all', 'All time']]],
	];
	var LEGACY = { '180d': '6mo', '365d': '1y', '730d': '2y', '1095d': '3y', '1825d': '5y', '3650d': '10y' };

	var settings = {
		theme: load('g1090ui-theme', 'system', true),
		smooth: load('g1090ui-smooth', 'light'),
		oneCol: load('g1090ui-onecol', false),
		showAdv: load('g1090ui-adv', false),
		overlay: load('g1090ui-overlay', true),
	};

	var state = {
		preset: '24h',
		from: 0, to: 0,
		history: [],
		manifest: null,
		cache: {},
		charts: {},
		vis: load('g1090ui-vis', {}),
		collapsed: load('g1090ui-collapsed', {}),
		tier: null,
		step: 60,
	};

	// ------------------------------------------------------------ utils

	function load(key, dflt, raw) {
		try {
			var v = localStorage.getItem(key);
			if (v == null) return dflt;
			return raw ? v : JSON.parse(v);
		} catch (e) { return dflt; }
	}
	function save(key, v, raw) {
		try { localStorage.setItem(key, raw ? v : JSON.stringify(v)); } catch (e) {}
	}
	function $(id) { return document.getElementById(id); }
	function el(tag, cls, html) {
		var e = document.createElement(tag);
		if (cls) e.className = cls;
		if (html != null) e.innerHTML = html;
		return e;
	}
	function esc(s) {
		return String(s).replace(/[&<>"]/g, function (c) {
			return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
		});
	}
	function now() { return Math.floor(Date.now() / 1000); }

	function parseDuration(s) {
		if (!s) return null;
		if (s === 'all') return 'all';
		var m = /^(\d+(?:\.\d+)?)(m|min|h|d|w|mo|y)$/.exec(String(s).trim());
		if (!m) return null;
		var mult = { m: 60, min: 60, h: 3600, d: DAY, w: 7 * DAY, mo: 30.4 * DAY, y: 365 * DAY }[m[2]];
		return Math.round(parseFloat(m[1]) * mult);
	}
	function presetLabel(key) {
		for (var g = 0; g < PRESET_GROUPS.length; g++) {
			var list = PRESET_GROUPS[g][1];
			for (var i = 0; i < list.length; i++) if (list[i][0] === key) return list[i][1];
		}
		var s = parseDuration(key);
		return s ? 'Last ' + fmtSpan(s) : key;
	}

	function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
	function hexToRgb(hex) {
		hex = hex.replace('#', '');
		if (hex.length === 3) hex = hex.replace(/./g, '$&$&');
		var n = parseInt(hex, 16);
		return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
	}
	function alpha(hex, a) {
		var c = hexToRgb(hex);
		return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
	}
	function tint(hex, amount) {
		var a = hexToRgb(hex), b = hexToRgb(cssVar('--surface'));
		return 'rgb(' + a.map(function (v, i) { return Math.round(v * amount + b[i] * (1 - amount)); }).join(',') + ')';
	}

	// ---- formatting

	function fmtNum(v, dp) {
		if (v == null || !isFinite(v)) return '–';
		var a = Math.abs(v);
		if (dp == null) dp = a >= 100 ? 0 : a >= 10 ? 1 : 2;
		if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
		if (a >= 1e4) return (v / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'k';
		if (a >= 1000 && dp === 0) return Math.round(v).toLocaleString();
		return v.toFixed(dp);
	}
	function fmtBytes(v, dp) {
		if (v == null || !isFinite(v)) return '–';
		var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0, a = Math.abs(v);
		while (a >= 1024 && i < u.length - 1) { a /= 1024; v /= 1024; i++; }
		return v.toFixed(dp != null ? dp : (a >= 100 || i === 0 ? 0 : 1)) + ' ' + u[i];
	}
	var BYTE_INCRS = [];
	for (var bk = 0; bk < 6; bk++) {
		[1, 2, 5, 10, 20, 50, 100, 200, 512].forEach(function (m) { BYTE_INCRS.push(m * Math.pow(1024, bk)); });
	}
	function fmtTime(t, opts) {
		opts = opts || {};
		var d = new Date(t * 1000);
		var o = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
		if (opts.year) o.year = 'numeric';
		if (opts.dateOnly) { delete o.hour; delete o.minute; }
		return d.toLocaleString(undefined, o);
	}
	function fmtSpan(s) {
		if (s < 2 * 3600) return Math.round(s / 60) + ' minutes';
		if (s < 3 * DAY) return +(s / 3600).toFixed(1) + ' hours';
		if (s < 120 * DAY) return +(s / DAY).toFixed(1) + ' days';
		if (s < 2 * 365 * DAY) return +(s / (30.4 * DAY)).toFixed(1) + ' months';
		return +(s / (365 * DAY)).toFixed(1) + ' years';
	}
	function fmtStep(s) {
		if (s < 120) return '1-min';
		if (s < 3600) return Math.round(s / 60) + '-min';
		if (s < 2 * DAY) return '~' + +(s / 3600).toFixed(s < 36000 ? 1 : 0) + 'h';
		return '~' + Math.round(s / DAY) + '-day';
	}
	function fmtAgo(t) {
		var s = now() - t;
		if (s < 45) return 'just now';
		if (s < 5400) return Math.round(s / 60) + ' min ago';
		if (s < 2 * DAY) return Math.round(s / 3600) + ' h ago';
		return Math.round(s / DAY) + ' days ago';
	}

	// ---- array math (null = no data, like rrdtool UNKN)

	function zip(arrs, f) {
		var n = 0;
		arrs.forEach(function (a) { if (a && a.length > n) n = a.length; });
		var out = new Array(n);
		for (var i = 0; i < n; i++) {
			out[i] = f.apply(null, arrs.map(function (a) { return a ? a[i] : null; }));
		}
		return out;
	}
	function map(a, f) { return a ? a.map(function (v) { return v == null ? null : f(v); }) : null; }
	function addnan() {
		var arrs = Array.prototype.filter.call(arguments, Boolean);
		if (!arrs.length) return null;
		return zip(arrs, function () {
			var s = null;
			for (var i = 0; i < arguments.length; i++) if (arguments[i] != null) s = (s || 0) + arguments[i];
			return s;
		});
	}
	function sub(a, b) {
		if (!a || !b) return a || null;
		return zip([a, b], function (x, y) { return x == null || y == null ? null : x - y; });
	}
	function stack(arrs) {
		var acc = null;
		return arrs.map(function (a) {
			acc = zip([acc, a], function (s, v) { return s == null && v == null ? null : (s || 0) + (v || 0); });
			return acc;
		});
	}
	function ema(a, step, win) {
		if (!a) return null;
		var k = Math.min(1, step / win), out = new Array(a.length), prev = null;
		for (var i = 0; i < a.length; i++) {
			var v = a[i];
			if (v == null) { out[i] = null; continue; }
			prev = prev == null ? v : prev + k * (v - prev);
			out[i] = prev;
		}
		return out;
	}
	// centred moving average over the non-null values, for display smoothing
	function smoothArr(a, half) {
		if (!a || half < 1) return a;
		var n = a.length, ps = new Float64Array(n + 1), pc = new Uint32Array(n + 1);
		for (var i = 0; i < n; i++) {
			ps[i + 1] = ps[i] + (a[i] == null ? 0 : a[i]);
			pc[i + 1] = pc[i] + (a[i] == null ? 0 : 1);
		}
		var out = new Array(n);
		for (var j = 0; j < n; j++) {
			if (a[j] == null) { out[j] = null; continue; }
			var lo = Math.max(0, j - half), hi = Math.min(n, j + half + 1);
			out[j] = (ps[hi] - ps[lo]) / (pc[hi] - pc[lo]);
		}
		return out;
	}
	function stats(a) {
		var n = 0, s = 0, mx = null, mn = null, last = null;
		if (a) for (var i = 0; i < a.length; i++) {
			var v = a[i];
			if (v == null) continue;
			n++; s += v; last = v;
			if (mx == null || v > mx) mx = v;
			if (mn == null || v < mn) mn = v;
		}
		return { avg: n ? s / n : null, max: mx, min: mn, last: last, sum: s, n: n };
	}
	function any(a) { return !!a && a.some(function (v) { return v != null; }); }

	// ------------------------------------------------------------ data

	function getJSON(name) {
		return fetch(DATA_URL + name + '?_=' + Date.now(), { cache: 'no-store' }).then(function (r) {
			if (!r.ok) throw new Error(name + ': HTTP ' + r.status);
			return r.json();
		});
	}
	function tiersFinestFirst() {
		return ((state.manifest && state.manifest.tiers) || []).filter(function (t) { return t.updated > 0; })
			.sort(function (a, b) { return a.step - b.step; });
	}
	function pickTier(from) {
		var tiers = tiersFinestFirst(), age = now() - from;
		for (var i = 0; i < tiers.length; i++) if (tiers[i].span * 1.01 >= age) return tiers[i];
		return tiers[tiers.length - 1];
	}
	function loadGroup(group, tier) {
		var key = group + '-' + tier.name, c = state.cache[key];
		if (c && c.updated >= tier.updated) return Promise.resolve(c.data);
		return getJSON(key + '.json').then(function (data) {
			state.cache[key] = { data: data, updated: tier.updated };
			return data;
		}).catch(function () { return c ? c.data : null; });
	}
	function makeView(data, from, to) {
		var i0 = Math.max(0, Math.ceil((from - data.start) / data.step));
		var i1 = Math.min(data.n - 1, Math.floor((to - data.start) / data.step));
		if (i1 < i0) i1 = i0 - 1;
		var x = [];
		for (var i = i0; i <= i1; i++) x.push(data.start + i * data.step);
		var cache = {};
		return {
			x: x, step: data.step, from: from, to: to,
			col: function (id) {
				if (!(id in cache)) {
					var a = data.cols[id];
					cache[id] = a ? a.slice(i0, i1 + 1) : null;
				}
				return cache[id];
			},
			has: function (id) { return any(this.col(id)); },
		};
	}

	// ------------------------------------------------------------ units

	function cfg() { return (state.manifest && state.manifest.config) || {}; }
	function rangeUnit() {
		var r = cfg().range;
		if (r === 'statute') return { k: 0.000621371, u: 'mi' };
		if (r === 'metric') return { k: 0.001, u: 'km' };
		return { k: 0.000539956803, u: 'nm' };
	}
	function tempConv(a) {
		var c = cfg(), div = c.temp_multiplier || 1000;
		return map(a, function (v) { v = v / div; return c.fahrenheit ? v * 1.8 + 32 : v; });
	}
	function tempUnit() { return cfg().fahrenheit ? '°F' : '°C'; }

	// ------------------------------------------------------------ chart definitions
	//
	// build(view, ctx) returns
	//   lines: [{label, color, data, raw?, width?, fill?, grad?, solid?, dash?, desc, adv?}]
	//   bands: [{label, color, hi, lo, a?, desc, adv?}]
	//   chips: [[label, value, unit?]]
	//   y: {min, max, softMin, softMax, mirror}, fmt(v) axis labels, tip(v) tooltip values

	function C(n) { return cssVar('--s' + n); }
	function N() { return cssVar('--neutral'); }
	function chips3(s, f, unit, peakLabel) {
		return [['Now', f(s.last), unit], ['Avg', f(s.avg), unit], [peakLabel || 'Peak', f(s.max), unit]];
	}
	var f0 = function (x) { return fmtNum(x, 0); };
	var f1 = function (x) { return fmtNum(x, 1); };

	function aircraftChart(isUat) {
		return function (v) {
			var total = v.col('ac_total'), pos = v.col('ac_pos'), tisb = v.col('ac_tisb'),
				mlat = isUat ? null : v.col('ac_mlat'), rgps = v.col('ac_gps');
			var gps = zip([rgps, pos, tisb, mlat], function (g, p, t, m) {
				if (g != null) return g;
				if (p == null) return null;
				return p - (t || 0) - (m || 0);
			});
			var lines = [
				{ label: 'All aircraft', color: C(1), data: total, grad: true, width: 2, desc: 'Every aircraft heard recently, with or without a position.' },
				{ label: 'ADS-B position', color: C(3), data: gps, desc: 'Aircraft broadcasting their own GPS position (ADS-B).' },
			];
			if (any(mlat)) lines.push({ label: 'MLAT position', color: C(7), data: mlat, desc: 'Position worked out by multilateration from several receivers (needs an MLAT client).' });
			if (any(tisb)) lines.push({ label: 'TIS-B position', color: C(4), data: tisb, desc: 'Position relayed by ground stations (mostly in the USA).', adv: true });
			lines.push({ label: 'No position', color: C(8), data: sub(total, pos), desc: 'Heard, but no position known, e.g. older Mode S transponders.' });
			var s = stats(total), smax = stats(v.col('ac_total_max'));
			return {
				lines: lines, y: { min: 0 },
				fmt: f0, tip: f0,
				chips: [['Now', f0(s.last)], ['Avg', f0(s.avg)], ['Peak', f0(smax.max != null ? smax.max : s.max)]],
			};
		};
	}

	function rangeChart(v) {
		var u = rangeUnit(), k = function (x) { return x * u.k; };
		var max = map(v.col('range_max'), k), maxAvg = map(v.col('range_max_avg'), k);
		var sa = stats(any(maxAvg) ? maxAvg : max), s = stats(max);
		var fu = function (x) { return fmtNum(x, 0); };
		return {
			lines: [
				{ label: 'Furthest', color: C(1), data: max, width: 2, desc: 'The most distant aircraft position received.' },
				{ label: 'Median', color: N(), data: map(v.col('range_median'), k), desc: 'Half of all positions were closer than this.' },
				{ label: 'Closest', color: C(2), data: map(v.col('range_min'), k), desc: 'The nearest aircraft position received.', adv: true },
			],
			bands: [{ label: 'Middle 50%', color: C(3), hi: map(v.col('range_q3'), k), lo: map(v.col('range_q1'), k), a: 0.22, desc: 'Half of all positions fall inside this distance band (1st to 3rd quartile).' }],
			y: { min: 0 },
			fmt: function (x) { return fmtNum(x, 0); },
			tip: function (x) { return fmtNum(x, 1) + ' ' + u.u; },
			chips: [['Now', fu(s.last), u.u], ['Typical max', fu(sa.avg), u.u], ['Record', fu(s.max), u.u]],
		};
	}

	function signalChart(isUat) {
		return function (v) {
			var median = v.col('sig_median'), signal = isUat ? null : v.col('sig_signal');
			var mes = zip([median, signal], function (m, s) { return m != null ? m : s; });
			var lines = [
				{ label: 'Loudest', color: C(1), data: v.col('sig_peak'), desc: 'The strongest message in each period. Near 0 dBFS means the receiver is close to overloading.' },
				{ label: 'Typical', color: N(), data: mes, width: 2, desc: 'The median message level.' },
				{ label: 'Weakest', color: C(2), data: v.col('sig_min'), desc: 'The quietest message the decoder still understood.' },
			];
			if (!isUat && v.has('sig_noise')) lines.push({ label: 'Noise floor', color: C(6), data: v.col('sig_noise'), desc: 'Background noise measured by the decoder. Lower is better.' });
			var sm = stats(mes), sp = stats(v.col('sig_peak'));
			var fd = function (x) { return x == null ? '–' : x.toFixed(1); };
			return {
				lines: lines,
				bands: [{ label: 'Middle 50%', color: C(3), hi: v.col('sig_q3'), lo: v.col('sig_q1'), a: 0.22, desc: 'Half of all messages fall in this level band.' }],
				y: { softMax: 0, softMin: -40 },
				fmt: f0,
				tip: function (x) { return x.toFixed(1) + ' dBFS'; },
				chips: [['Typical', fd(sm.avg), 'dBFS'], ['Loudest', fd(sp.max), 'dBFS']],
			};
		};
	}

	function gainChart(v) {
		var g = v.col('gain'), s = stats(g);
		return {
			lines: [{ label: 'Gain', color: C(8), data: g, width: 2, desc: 'Receiver gain in dB.', nosmooth: true }],
			y: {}, fmt: f1, tip: function (x) { return x.toFixed(1) + ' dB'; },
			chips: [['Now', f1(s.last), 'dB'], ['Range', f1(s.min) + '–' + f1(s.max), 'dB']],
		};
	}

	function weekOverlay(x, d8) {
		if (!d8) return null;
		var msg = addnan(d8.cols.msg_local, d8.cols.msg_remote);
		if (!msg) return null;
		var avg = [], lo = [], hi = [], seen = false;
		for (var i = 0; i < x.length; i++) {
			var s = 0, n = 0, mn = null, mx = null;
			for (var k = 1; k <= 7; k++) {
				var j = Math.round((x[i] - k * DAY - d8.start) / d8.step);
				var val = j >= 0 && j < d8.n ? msg[j] : null;
				if (val == null) continue;
				s += val; n++;
				if (mn == null || val < mn) mn = val;
				if (mx == null || val > mx) mx = val;
			}
			if (n >= 3) { avg.push(s / n); lo.push(mn); hi.push(mx); seen = true; }
			else { avg.push(null); lo.push(null); hi.push(null); }
		}
		return seen ? { avg: avg, lo: lo, hi: hi } : null;
	}

	function messagesChart(v, ctx) {
		var msgs = addnan(v.col('msg_local'), v.col('msg_remote'));
		var lines = [], bands = [];
		var wk = ctx.overlayOn ? weekOverlay(v.x, ctx.d8) : null;
		if (wk) {
			bands.push({ label: 'Last 7 days range', color: N(), hi: wk.hi, lo: wk.lo, a: 0.15, desc: 'Lowest to highest rate at this time of day over the previous 7 days.' });
			lines.push({ label: 'Last 7 days average', color: N(), data: wk.avg, dash: [5, 4], width: 1.5, desc: 'Average rate at this time of day over the previous 7 days. Compare today against it.' });
		}
		lines.push({ label: 'Messages', color: C(1), data: msgs, grad: true, width: 2, desc: 'All messages decoded per second (local receiver plus any network input).' });
		lines.push({ label: 'With position', color: C(3), data: v.col('msg_pos'), desc: 'Messages per second that carried an aircraft position.' });
		var strong = v.col('msg_strong');
		if (any(strong) && !ctx.hasAirspy) lines.push({ label: 'Very strong', color: C(8), data: strong, fill: 0.3, desc: 'Messages louder than −3 dBFS. Under ~5% of all messages is fine; much more suggests the gain is too high.' });
		var s = stats(msgs), ss = stats(strong);
		var c = chips3(s, f0, '/s');
		if (ss.n && s.sum) c.push(['Very strong', (100 * ss.sum / s.sum).toFixed(1), '%']);
		return { lines: lines, bands: bands, y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 0) + ' /s'; }, chips: c };
	}

	function maximaChart(v) {
		var m = addnan(v.col('msg_local_max'), v.col('msg_remote_max')), p = v.col('msg_pos_max');
		return {
			lines: [
				{ label: 'Peak messages', color: C(1), data: m, width: 2, desc: 'The highest one-second message rate in each period.' },
				{ label: 'Peak positions', color: C(3), data: p, desc: 'The highest one-second position rate in each period.' },
			],
			y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 0) + ' /s'; },
			chips: [['Messages', f0(stats(m).max), '/s'], ['Positions', f0(stats(p).max), '/s']],
		};
	}

	function perAircraftChart(v) {
		var msgs = addnan(v.col('msg_local'), v.col('msg_remote'));
		var rate = zip([msgs, v.col('ac_total')], function (m, a) { return m == null || !a ? null : m / a; });
		return {
			lines: [{ label: 'Messages per aircraft', color: C(1), data: rate, width: 2, grad: true, desc: 'Messages per second divided by the number of aircraft.' }],
			y: { min: 0 }, fmt: f1, tip: function (x) { return x.toFixed(1) + ' /s'; },
			chips: chips3(stats(rate), f1, '/s'),
		};
	}

	function tracksChart(v) {
		var all = map(v.col('tracks_all'), function (x) { return x * 3600; });
		var single = map(v.col('tracks_single'), function (x) { return x * 3600; });
		var multi = ema(sub(all, single), v.step, 480);
		single = ema(single, v.step, 480);
		var st = stack([multi, single]);
		var tot = stats(addnan(multi, single)), sing = stats(single);
		return {
			lines: [
				{ label: 'One message only', color: C(2), data: st[1], raw: single, fill: 1, solid: true, desc: 'Tracks with a single message: usually noise or aircraft at the very edge of range.' },
				{ label: 'Real tracks', color: C(1), data: st[0], raw: multi, fill: 1, solid: true, desc: 'Tracks with more than one message: aircraft genuinely received.' },
			],
			y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 0) + ' /h'; },
			chips: [['Avg', f0(tot.avg), '/h'], ['Peak', f0(tot.max), '/h'], ['One-message', tot.sum ? (100 * sing.sum / tot.sum).toFixed(0) : '–', '%']],
		};
	}

	function receiverCpuChart(v) {
		var pc = function (x) { return x / 10; };
		var reader = map(v.col('cpu_reader'), pc), bg = map(v.col('cpu_background'), pc),
			demod = map(v.col('cpu_demod'), pc), airspy = map(v.col('cpu_airspy'), pc);
		var st = stack([reader, bg, demod]);
		var lines = [
			{ label: 'Demodulator', color: C(7), data: st[2], raw: demod, fill: 1, solid: true, desc: 'Turning the raw radio signal into messages. The heaviest part.' },
			{ label: 'Other', color: C(3), data: st[1], raw: bg, fill: 1, solid: true, desc: 'Network output, JSON files and other background work.' },
			{ label: 'USB', color: C(1), data: st[0], raw: reader, fill: 1, solid: true, desc: 'Reading samples from the SDR over USB.' },
		];
		if (any(airspy)) lines.push({ label: 'Airspy', color: C(2), data: airspy, width: 1.5, desc: 'CPU used by airspy_adsb.' });
		var p = function (x) { return fmtNum(x, 1); };
		return {
			lines: lines, y: { min: 0, softMax: 5 },
			fmt: function (x) { return fmtNum(x, 0) + '%'; }, tip: function (x) { return x.toFixed(1) + '%'; },
			chips: chips3(stats(st[2]), p, '%'),
		};
	}

	function dfChart(v) {
		var types = [[17, 'ADS-B'], [11, 'All-call replies (½)'], [4, 'Altitude replies'], [5, 'Squawk replies'], [20, 'Comm-B altitude'], [21, 'Comm-B squawk'], [0, 'Short air-air'], [16, 'Long air-air'], [18, 'TIS-B / non-transponder'], [19, 'Military']];
		var lines = [];
		types.forEach(function (t, i) {
			var a = v.col('df_' + t[0]);
			if (!any(a)) return;
			lines.push({
				label: 'DF' + t[0], color: C((i % 8) + 1), dash: i >= 8 ? [4, 3] : null,
				data: map(a, function (x) { return x / (t[0] === 11 ? 120 : 60); }),
				desc: t[1], adv: i >= 6,
			});
		});
		return { lines: lines, y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 1) + ' /s'; }, chips: [] };
	}

	function uatMessagesChart(v) {
		var m = v.col('msg');
		return {
			lines: [{ label: 'Messages', color: C(1), data: m, width: 2, grad: true, desc: 'UAT messages decoded per second.' }],
			y: { min: 0 }, fmt: f1, tip: function (x) { return x.toFixed(1) + ' /s'; },
			chips: chips3(stats(m), f1, '/s'),
		};
	}

	function airspySignal(m) {
		return function (v) {
			var med = v.col(m + '_median');
			return {
				lines: [
					{ label: 'Loudest', color: C(1), data: v.col(m + '_max'), desc: 'Highest value in each period.' },
					{ label: 'Typical', color: N(), data: med, width: 2, desc: 'Median value.' },
					{ label: 'Lowest', color: C(2), data: v.col(m + '_min'), desc: 'Lowest value in each period.' },
				],
				bands: [
					{ label: 'Middle 90%', color: C(1), hi: v.col(m + '_p95'), lo: v.col(m + '_p5'), a: 0.12, desc: '5th to 95th percentile.' },
					{ label: 'Middle 50%', color: C(3), hi: v.col(m + '_q3'), lo: v.col(m + '_q1'), a: 0.25, desc: '1st to 3rd quartile.' },
				],
				y: { min: 0, softMax: m === 'snr' ? 45 : 75 }, fmt: f0,
				tip: function (x) { return x.toFixed(1) + ' dB'; },
				chips: [['Typical', f1(stats(med).avg), 'dB']],
			};
		};
	}

	function airspyMiscChart(v) {
		var lost = map(v.col('lost_buffers'), function (x) { return x * 60; });
		var ac = stats(v.col('aircraft_count'));
		return {
			lines: [
				{ label: 'Gain', color: C(8), data: v.col('gain'), width: 2, desc: 'Airspy gain setting.', nosmooth: true },
				{ label: 'Sample rate', color: C(1), data: v.col('samplerate'), width: 2, desc: 'Sample rate in MS/s.', nosmooth: true },
				{ label: 'Preamble filter', color: C(6), data: v.col('preamble_filter'), width: 2, desc: 'Preamble filter setting.' },
				{ label: 'Lost buffers / min', color: C(2), data: lost, width: 2, desc: 'Sample buffers dropped, usually from CPU or USB overload. Should be 0.' },
			],
			y: { min: 0 }, fmt: f0, tip: f1,
			chips: [['Lost buffers', f0(stats(v.col('lost_buffers')).sum * v.step)], ['Aircraft avg', f0(ac.avg)]],
		};
	}

	function systemCpuChart(v) {
		var names = ['idle', 'interrupt', 'nice', 'softirq', 'steal', 'system', 'user', 'wait'];
		var raw = {};
		names.forEach(function (n) { raw[n] = v.col('cpu_' + n); });
		var total = addnan.apply(null, names.map(function (n) { return raw[n]; }));
		var pct = {};
		names.forEach(function (n) {
			pct[n] = zip([raw[n], total], function (a, t) { return a == null || !t ? null : 100 * a / t; });
		});
		var order = [
			['user', 'Programs', 1, 'Normal programs: the decoder, feeders and so on.'],
			['nice', 'Low priority', 3, 'Low-priority programs, such as graph drawing.'],
			['system', 'System', 2, 'The operating system kernel.'],
			['wait', 'Waiting for disk', 8, 'Waiting for the disk or SD card. High values can mean a slow or worn SD card.'],
			['interrupt', 'Interrupts', 7, 'Hardware interrupt handling.'],
			['softirq', 'Soft interrupts', 5, 'Deferred interrupt work, mostly networking and USB.'],
			['steal', 'Steal', 4, 'Time taken by the host (virtual machines only).'],
		].filter(function (o) { return any(pct[o[0]]) && stats(pct[o[0]]).max > 0.05; });
		var st = stack(order.map(function (o) { return pct[o[0]]; }));
		var lines = [];
		for (var i = order.length - 1; i >= 0; i--) {
			lines.push({ label: order[i][1], color: C(order[i][2]), data: st[i], raw: pct[order[i][0]], fill: 1, solid: true, desc: order[i][3] });
		}
		var usage = st.length ? st[st.length - 1] : null;
		return {
			lines: lines, y: { min: 0, softMax: 5 },
			fmt: function (x) { return fmtNum(x, 0) + '%'; }, tip: function (x) { return x.toFixed(1) + '%'; },
			chips: chips3(stats(usage), f1, '%'),
		};
	}

	function tempChart(v) {
		var u = tempUnit();
		var avg = tempConv(v.col('temp_cpu')), mx = tempConv(v.col('temp_cpu_max')), mn = tempConv(v.col('temp_cpu_min'));
		var lines = [{ label: 'CPU', color: C(2), data: avg, width: 2, desc: 'Average CPU temperature.' }];
		var other = tempConv(v.col('temp_other'));
		if (any(other)) lines.push({ label: 'Other sensor', color: C(1), data: other, width: 2, desc: 'Second temperature sensor.' });
		return {
			lines: lines,
			bands: [{ label: 'CPU low–high', color: C(2), hi: mx, lo: mn, a: 0.16, desc: 'Lowest and highest CPU temperature in each period.' }],
			y: {}, fmt: function (x) { return fmtNum(x, 0) + '°'; }, tip: function (x) { return x.toFixed(1) + ' ' + u; },
			chips: [['Now', f1(stats(avg).last), u], ['Avg', f1(stats(avg).avg), u], ['Hottest', f1(stats(mx).max), u]],
		};
	}

	function memoryChart(v) {
		var parts = [
			['used', 'Used by programs', 1, 'Memory programs are actively using.'],
			['buffers', 'Buffers', 3, 'Temporary storage for disk I/O; freed when needed.'],
			['cached', 'Cache', 4, 'Files kept in memory to speed things up; freed when needed. A full cache is normal and healthy.'],
			['free', 'Unused', 0, 'Completely unused memory.'],
		];
		var st = stack(parts.map(function (p) { return v.col('mem_' + p[0]); }));
		var lines = [];
		for (var i = parts.length - 1; i >= 0; i--) {
			lines.push({
				label: parts[i][1], color: parts[i][2] ? C(parts[i][2]) : N(), a: parts[i][2] ? null : 0.3,
				data: st[i], raw: v.col('mem_' + parts[i][0]), fill: 1, solid: true, desc: parts[i][3],
			});
		}
		var used = stats(v.col('mem_used')), tot = stats(st[3]);
		return {
			lines: lines, y: { min: 0 }, bytes: true,
			fmt: function (x) { return fmtBytes(x, 0); }, tip: function (x) { return fmtBytes(x); },
			chips: [['Used now', fmtBytes(used.last)], ['Total', fmtBytes(tot.last)], ['In use', tot.last ? (100 * used.last / tot.last).toFixed(0) : '–', '%']],
		};
	}

	function diskUsageChart(v) {
		var used = addnan(v.col('df_used'), v.col('df_reserved')), free = v.col('df_free');
		var st = stack([used, free]);
		var su = stats(used), sf = stats(free);
		return {
			lines: [
				{ label: 'Free', color: N(), a: 0.3, data: st[1], raw: free, fill: 1, solid: true, desc: 'Space still available.' },
				{ label: 'Used', color: C(1), data: st[0], raw: used, fill: 1, solid: true, desc: 'Space in use (including space reserved for the system).' },
			],
			y: { min: 0 }, bytes: true,
			fmt: function (x) { return fmtBytes(x, 0); }, tip: function (x) { return fmtBytes(x); },
			chips: [['Used', fmtBytes(su.last)], ['Free', fmtBytes(sf.last)], ['Full', su.last != null && sf.last != null ? (100 * su.last / (su.last + sf.last)).toFixed(0) : '–', '%']],
		};
	}

	function mirror(labels, descs, a, b, fmt, tip, bytes) {
		var neg = map(b, function (x) { return -x; });
		return {
			lines: [
				{ label: labels[0], color: C(1), data: a, fill: 0.25, width: 1.5, desc: descs[0] },
				{ label: labels[1], color: C(2), data: neg, raw: b, fill: 0.25, width: 1.5, desc: descs[1] },
			],
			y: { softMin: -1, softMax: 1, mirror: true }, bytes: !!bytes,
			fmt: function (x) { return fmt(Math.abs(x)); }, tip: tip,
			chips: [[labels[0] + ' avg', tip(stats(a).avg)], [labels[1] + ' avg', tip(stats(b).avg)]],
		};
	}
	function diskIopsChart(v) {
		return mirror(['Reads', 'Writes'], ['Read operations per second (above the line).', 'Write operations per second (below the line).'],
			v.col('disk_ops_read'), v.col('disk_ops_write'), f0, function (x) { return fmtNum(x, 1) + ' /s'; });
	}
	function diskBwChart(v) {
		return mirror(['Reads', 'Writes'], ['Data read per second (above the line).', 'Data written per second (below the line).'],
			v.col('disk_bytes_read'), v.col('disk_bytes_write'),
			function (x) { return fmtBytes(x, 0); }, function (x) { return fmtBytes(x) + '/s'; }, true);
	}
	function netIfaces() {
		return ((state.manifest.groups.system) || []).filter(function (id) { return /^net_.*_rx$/.test(id); })
			.map(function (id) { return id.slice(4, -3); });
	}
	function networkChart(v) {
		var ifs = netIfaces();
		var rx = addnan.apply(null, ifs.map(function (i) { return v.col('net_' + i + '_rx'); }));
		var tx = addnan.apply(null, ifs.map(function (i) { return v.col('net_' + i + '_tx'); }));
		return mirror(['Download', 'Upload'], ['Data received per second (above the line).', 'Data sent per second (below the line), mostly feeding aggregator sites.'],
			rx, tx, function (x) { return fmtBytes(x, 0); }, function (x) { return fmtBytes(x) + '/s'; }, true);
	}

	var SECTIONS = [
		{
			id: 'traffic', group: 'adsb', title: 'Traffic', desc: 'What your receiver is hearing', charts: [
				{
					id: 'messages', title: 'Messages received', unit: 'messages per second', wide: true, height: 260, build: messagesChart, need: ['msg_local'], overlay: true,
					src: ['msg_local', 'msg_remote', 'msg_pos', 'msg_strong'], calc: 'Messages = local accepted + remote accepted.',
					info: 'How many messages your receiver decodes every second. This is the best single number for how much your station hears.',
					tip: 'A daily rhythm (busy days, quiet nights) is normal. A drop that breaks the usual pattern points to the antenna, cable, SDR or decoder.',
				},
				{
					id: 'aircraft', title: 'Aircraft tracked', unit: 'aircraft', build: aircraftChart(false), need: ['ac_total'],
					src: ['ac_total', 'ac_total_max', 'ac_pos', 'ac_gps', 'ac_mlat', 'ac_tisb'], calc: 'No position = all aircraft − aircraft with a position.',
					info: 'How many aircraft your receiver is tracking at once, and how many of them have a known position.',
					tip: 'The gap between "All aircraft" and the position lines is aircraft you can hear but not place on a map.',
				},
				{
					id: 'tracks', title: 'New aircraft per hour', unit: 'tracks per hour, 8-min smoothing', build: tracksChart, need: ['tracks_all'],
					src: ['tracks_all', 'tracks_single'], calc: 'Real tracks = all tracks − one-message tracks, both × 3600 and smoothed over 8 minutes.',
					info: 'A new track starts each time an aircraft is heard for the first time. This counts how many start per hour.',
					tip: 'A large share of one-message tracks usually means noise or interference rather than real aircraft.',
				},
				{
					id: 'per_ac', title: 'Messages per aircraft', unit: 'messages per second, per aircraft', build: perAircraftChart, need: ['msg_local', 'ac_total'], all: true,
					src: ['msg_local', 'msg_remote', 'ac_total'], calc: 'Messages per second ÷ aircraft tracked.',
					info: 'How many messages you get from each aircraft on average. It shows reception quality without depending on how busy the sky is.',
					tip: 'Higher is better: you hear each aircraft more clearly. Spikes at quiet times with very few aircraft are normal.',
				},
			],
		},
		{
			id: 'reception', group: 'adsb', title: 'Reception', desc: 'How far and how clearly you receive', charts: [
				{
					id: 'range', title: 'Distance to aircraft', unit: null, build: rangeChart, need: ['range_max'],
					src: ['range_max', 'range_max_avg', 'range_median', 'range_min', 'range_q1', 'range_q3'],
					info: 'How far away the aircraft you receive are, measured from the receiver location set in your decoder.',
					tip: 'Range is limited by antenna height, obstacles and the horizon. It often drops at night simply because fewer high-flying aircraft are around.',
				},
				{
					id: 'signal', title: 'Signal strength', unit: 'dBFS, 0 = loudest the SDR can measure', build: signalChart(false), need: ['sig_median', 'sig_signal'],
					src: ['sig_signal', 'sig_median', 'sig_peak', 'sig_min', 'sig_q1', 'sig_q3', 'sig_noise'], calc: 'Typical = median level, or the mean level on decoders that do not report a median.',
					info: 'How loud received messages are. dBFS counts down from 0 (the loudest the receiver can handle), so −20 is quieter than −5.',
					tip: 'If "Loudest" sits near 0 dBFS, try lowering the gain. A rising noise floor can mean new interference nearby.',
				},
				{
					id: 'maxima', title: 'Peak rates', unit: 'per second', build: maximaChart, need: ['msg_local_max'],
					src: ['msg_local_max', 'msg_remote_max', 'msg_pos_max'],
					info: 'The busiest single moment in each time slot, rather than the average. Shows how much your setup copes with at its peak.',
				},
				{
					id: 'gain', title: 'Receiver gain', unit: 'dB', build: gainChart, need: ['gain'],
					src: ['gain'],
					info: 'The gain setting the decoder reports. With automatic gain you will see it adjust over time.',
				},
			],
		},
		{
			id: 'decoder', group: 'adsb', title: 'Decoder', desc: 'How hard the decoding software works', charts: [
				{
					id: 'rcpu', title: 'Decoder CPU use', unit: '% of one CPU core', build: receiverCpuChart, need: ['cpu_demod'],
					src: ['cpu_reader', 'cpu_background', 'cpu_demod', 'cpu_airspy'], calc: 'Each value is milliseconds of CPU per second ÷ 10.',
					info: 'CPU time the decoder (readsb / dump1090) uses, as a share of one core.',
					tip: 'If the total gets close to 100%, the decoder cannot keep up and messages are lost.',
				},
				{
					id: 'df', title: 'Message types', unit: 'messages per second by downlink format', build: dfChart, need: ['df_17'],
					src: ['df_17', 'df_11', 'df_4', 'df_5', 'df_20', 'df_21', 'df_0', 'df_16', 'df_18', 'df_19'], calc: 'Per-minute counts ÷ 60 (DF11 ÷ 120 so it fits).',
					info: 'Messages split by type ("downlink format"). DF17 is ADS-B; the others are mostly replies to radar interrogations.',
				},
			],
		},
		{
			id: 'uat', group: 'uat', title: 'UAT 978 MHz', desc: 'The US-only 978 MHz data link', charts: [
				{ id: 'uat_messages', title: 'Messages received', unit: 'messages per second', build: uatMessagesChart, need: ['msg'], src: ['msg'], info: 'UAT messages decoded per second by dump978.' },
				{ id: 'uat_aircraft', title: 'Aircraft tracked', unit: 'aircraft', build: aircraftChart(true), need: ['ac_total'], src: ['ac_total', 'ac_pos', 'ac_gps', 'ac_tisb'], info: 'UAT aircraft tracked at once, and how many have a position.' },
				{ id: 'uat_range', title: 'Distance to aircraft', build: rangeChart, need: ['range_max'], src: ['range_max', 'range_max_avg', 'range_median', 'range_min', 'range_q1', 'range_q3'], info: 'How far away the UAT aircraft you receive are.' },
				{ id: 'uat_signal', title: 'Signal strength', unit: 'dBFS', build: signalChart(true), need: ['sig_median'], src: ['sig_median', 'sig_peak', 'sig_min', 'sig_q1', 'sig_q3'], info: 'How loud received UAT messages are.' },
				{ id: 'uat_gain', title: 'Receiver gain', unit: 'dB', build: gainChart, need: ['gain'], src: ['gain'], info: 'The UAT receiver gain setting.' },
			],
		},
		{
			id: 'airspy', group: 'airspy', title: 'Airspy', desc: 'Statistics from airspy_adsb', charts: [
				{ id: 'as_rssi', title: 'Signal strength (RSSI)', unit: 'dB', build: airspySignal('rssi'), need: ['rssi_median'], src: ['rssi_min', 'rssi_p5', 'rssi_q1', 'rssi_median', 'rssi_q3', 'rssi_p95', 'rssi_max'], info: 'Received signal strength of decoded messages.' },
				{ id: 'as_snr', title: 'Signal to noise', unit: 'dB', build: airspySignal('snr'), need: ['snr_median'], src: ['snr_min', 'snr_p5', 'snr_q1', 'snr_median', 'snr_q3', 'snr_p95', 'snr_max'], info: 'How far messages stand out above the noise. Higher is better.' },
				{ id: 'as_noise', title: 'Noise', unit: 'dB', build: airspySignal('noise'), need: ['noise_median'], src: ['noise_min', 'noise_p5', 'noise_q1', 'noise_median', 'noise_q3', 'noise_p95', 'noise_max'], info: 'Background noise level. Lower is better.' },
				{ id: 'as_misc', title: 'Settings and health', build: airspyMiscChart, need: ['samplerate'], src: ['gain', 'samplerate', 'preamble_filter', 'lost_buffers', 'aircraft_count'], info: 'Airspy settings, plus lost buffers (data dropped because the computer could not keep up).' },
			],
		},
		{
			id: 'system', group: 'system', title: 'System health', desc: 'The computer running your receiver', charts: [
				{
					id: 'cpu', title: 'CPU use', unit: '% of all cores', wide: true, build: systemCpuChart, need: ['cpu_idle'],
					src: ['cpu_user', 'cpu_nice', 'cpu_system', 'cpu_wait', 'cpu_interrupt', 'cpu_softirq', 'cpu_steal', 'cpu_idle'], calc: 'Each state ÷ the sum of all states (including idle) × 100.',
					info: 'How busy the processor is, averaged across all cores.',
					tip: 'Constant high "Waiting for disk" often means the SD card is slow or wearing out.',
				},
				{
					id: 'temp', title: 'Temperature', build: tempChart, need: ['temp_cpu'],
					src: ['temp_cpu', 'temp_cpu_max', 'temp_cpu_min', 'temp_other'], calc: 'Raw sensor value ÷ TEMP_MULTIPLIER from /etc/default/graphs1090.',
					info: 'CPU temperature.',
					tip: 'A Raspberry Pi slows itself down from about 80 °C. A heatsink or better airflow helps.',
				},
				{
					id: 'memory', title: 'Memory', build: memoryChart, need: ['mem_used'],
					src: ['mem_used', 'mem_buffers', 'mem_cached', 'mem_free'],
					info: 'How the computer\'s memory (RAM) is being used.',
					tip: 'Cache taking most of the memory is normal; it is given back the moment a program needs it.',
				},
				{
					id: 'network', title: 'Network traffic', build: networkChart, needRe: /^net_/,
					srcFn: function () { var o = []; netIfaces().forEach(function (i) { o.push('net_' + i + '_rx', 'net_' + i + '_tx'); }); return o; },
					calc: 'Sum of all network interfaces except loopback.',
					info: 'Data sent and received over the network. Upload is drawn below the zero line.',
				},
				{
					id: 'disk_usage', title: 'Disk space', build: diskUsageChart, need: ['df_used'],
					src: ['df_used', 'df_reserved', 'df_free'], calc: 'Used = used + reserved.',
					info: 'How full the root file system (usually the SD card) is.',
					tip: 'If it fills up completely, logging, graphs and updates can stop working.',
				},
				{
					id: 'disk_iops', title: 'Disk activity', unit: 'operations per second', build: diskIopsChart, need: ['disk_ops_read'],
					src: ['disk_ops_read', 'disk_ops_write'],
					info: 'How many read and write operations the disk handles each second. Writes are drawn below the zero line.',
					tip: 'Lots of constant writing wears out SD cards over time.',
				},
				{
					id: 'disk_bw', title: 'Disk throughput', build: diskBwChart, need: ['disk_bytes_read'],
					src: ['disk_bytes_read', 'disk_bytes_write'],
					info: 'How much data is read from and written to the disk each second. Writes are drawn below the zero line.',
				},
			],
		},
	];

	// what each exported series means in the decoder's stats.json / collectd
	var SOURCE_NOTES = {
		msg_local: 'stats.json: local accepted messages',
		msg_remote: 'stats.json: remote (network) accepted messages',
		msg_strong: 'stats.json: local strong signals (> −3 dBFS)',
		msg_pos: 'stats.json: position messages',
		ac_total: 'aircraft.json: aircraft seen recently',
		ac_pos: 'aircraft.json: aircraft with a position',
		ac_gps: 'aircraft.json: aircraft with an ADS-B position',
		ac_mlat: 'aircraft.json: aircraft with an MLAT position',
		ac_tisb: 'aircraft.json: aircraft with a TIS-B position',
		range_max: 'calculated by dump1090.py from aircraft.json positions',
		sig_signal: 'stats.json: local signal (mean)',
		sig_noise: 'stats.json: local noise',
		sig_peak: 'stats.json: local peak signal',
		tracks_all: 'stats.json: tracks all',
		tracks_single: 'stats.json: tracks single message',
		cpu_demod: 'stats.json: cpu demod (ms per second)',
		cpu_reader: 'stats.json: cpu reader (ms per second)',
		cpu_background: 'stats.json: cpu background (ms per second)',
		gain: 'stats.json: gain_db',
		temp_cpu: 'system_stats.py: CPU thermal zone',
		mem_used: 'system_stats.py: /proc/meminfo',
	};

	function chartAvailable(def, ids) {
		if (def.needRe) return ids.some(function (id) { return def.needRe.test(id); });
		var has = function (id) { return ids.indexOf(id) >= 0; };
		return def.all ? def.need.every(has) : def.need.some(has);
	}

	// ------------------------------------------------------------ KPI cards

	var ICONS = {
		plane: '<path d="M10.2 13.6L3 11.2l1-1.6 8 .9 4.2-4.6c.8-.8 2.2-.9 2.9-.2.7.7.6 2.1-.2 2.9l-4.6 4.2.9 8-1.6 1-2.4-7.2-3 2.7.3 2.3-1.2 1.2-1.5-3-3-1.5 1.2-1.2 2.3.3z"/>',
		wave: '<path d="M3 12h3l3-7 4 14 3-7h5"/>',
		target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
		bars: '<path d="M5 20v-4M10 20v-8M15 20v-12M20 20V4"/>',
		pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
		temp: '<path d="M10 13.5V5a2 2 0 0 1 4 0v8.5a4 4 0 1 1-4 0z"/><path d="M12 9v6"/>',
	};

	var KPIS = [
		{
			id: 'aircraft', label: 'Aircraft', icon: 'plane', group: 'adsb', chart: 'aircraft',
			get: function (v) { return { a: v.col('ac_total'), peak: stats(v.col('ac_total_max')).max, f: f0, delta: 'pct' }; },
		},
		{
			id: 'messages', label: 'Messages', unit: '/s', icon: 'wave', group: 'adsb', chart: 'messages',
			get: function (v) { return { a: addnan(v.col('msg_local'), v.col('msg_remote')), f: f0, delta: 'pct' }; },
		},
		{
			id: 'range', label: 'Furthest aircraft', icon: 'target', group: 'adsb', chart: 'range',
			get: function (v) {
				var u = rangeUnit();
				return { a: map(v.col('range_max'), function (x) { return x * u.k; }), unit: u.u, f: f0, delta: 'abs', peakLabel: 'record' };
			},
		},
		{
			id: 'signal', label: 'Typical signal', unit: 'dBFS', icon: 'bars', group: 'adsb', chart: 'signal',
			get: function (v) {
				var a = v.col('sig_median');
				if (!any(a)) a = v.col('sig_signal');
				return { a: a, f: function (x) { return x == null ? '–' : x.toFixed(1); }, delta: 'abs', noPeak: true };
			},
		},
		{
			id: 'positions', label: 'Positions', unit: '/s', icon: 'pin', group: 'adsb', chart: 'messages',
			get: function (v) { return { a: v.col('msg_pos'), f: f0, delta: 'pct' }; },
		},
		{
			id: 'temp', label: 'CPU temperature', icon: 'temp', group: 'system', chart: 'temp',
			get: function (v) { return { a: tempConv(v.col('temp_cpu')), unit: tempUnit(), f: f1, delta: 'abs', peakLabel: 'hottest' }; },
		},
	];

	function sparkPath(a, w, h) {
		var n = a.length, buckets = Math.min(n, 120), pts = [];
		var lo = Infinity, hi = -Infinity;
		for (var b = 0; b < buckets; b++) {
			var i0 = Math.floor(b * n / buckets), i1 = Math.floor((b + 1) * n / buckets), s = 0, c = 0;
			for (var i = i0; i < i1; i++) if (a[i] != null) { s += a[i]; c++; }
			var v = c ? s / c : null;
			pts.push(v);
			if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
		}
		if (!isFinite(lo)) return null;
		if (hi === lo) { hi += 1; lo -= 1; }
		var line = '', first = null, last = null;
		pts.forEach(function (v, i) {
			if (v == null) return;
			var x = (i / Math.max(1, buckets - 1)) * w, y = h - 3 - ((v - lo) / (hi - lo)) * (h - 8);
			line += (line ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
			if (first == null) first = x;
			last = x;
		});
		return { line: line, area: line + 'L' + last.toFixed(1) + ' ' + h + 'L' + first.toFixed(1) + ' ' + h + 'Z' };
	}

	function renderKpis(views) {
		var box = $('kpis'), html = '';
		var color = C(1);
		KPIS.forEach(function (k) {
			var v = views[k.group];
			if (!v) return;
			var r = k.get(v);
			var s = stats(r.a);
			if (!s.n) return;
			var unit = r.unit || k.unit || '';
			var delta = '';
			if (s.last != null && s.avg != null && r.delta) {
				var d;
				if (r.delta === 'pct' && s.avg) {
					d = 100 * (s.last - s.avg) / Math.abs(s.avg);
					delta = Math.abs(d) < 2 ? 'about avg' : (d > 0 ? '▲ ' : '▼ ') + Math.abs(d).toFixed(0) + '% vs avg';
				} else if (r.delta === 'abs') {
					d = s.last - s.avg;
					delta = Math.abs(d) < 0.05 * Math.max(1, Math.abs(s.avg)) ? 'about avg' : (d > 0 ? '▲ ' : '▼ ') + r.f(Math.abs(d)) + ' vs avg';
				}
			}
			var sp = sparkPath(r.a, 200, 38);
			var gid = 'kg-' + k.id;
			var subtxt = 'avg ' + r.f(s.avg) + (r.noPeak ? '' : ' · ' + (r.peakLabel || 'peak') + ' ' + r.f(r.peak != null ? r.peak : s.max));
			html += '<button class="kpi" data-chart="' + k.chart + '" title="Show the ' + esc(k.label.toLowerCase()) + ' chart">' +
				'<div class="kpi-top"><span class="kpi-ico"><svg viewBox="0 0 24 24">' + ICONS[k.icon] + '</svg></span>' +
				'<span class="kpi-label">' + esc(k.label) + '</span></div>' +
				'<div class="kpi-val"><b>' + esc(r.f(s.last)) + '</b><small>' + esc(unit) + '</small>' +
				(delta ? '<span class="kpi-delta">' + esc(delta) + '</span>' : '') + '</div>' +
				'<div class="kpi-sub">' + esc(subtxt) + '</div>' +
				'<div class="kpi-spark">' + (sp ? '<svg viewBox="0 0 200 38" preserveAspectRatio="none" aria-hidden="true">' +
					'<defs><linearGradient id="' + gid + '" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="' + color + '" stop-opacity=".28"/><stop offset="1" stop-color="' + color + '" stop-opacity="0"/></linearGradient></defs>' +
					'<path d="' + sp.area + '" fill="url(#' + gid + ')"/><path d="' + sp.line + '" fill="none" stroke="' + color + '" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>' : '') +
				'</div></button>';
		});
		box.innerHTML = html;
		Array.prototype.forEach.call(box.querySelectorAll('.kpi'), function (b) {
			b.onclick = function () { focusChart(b.dataset.chart); };
		});
	}

	function focusChart(id) {
		var c = state.charts[id];
		if (!c) return;
		var secId = c.def.section;
		if (state.collapsed[secId]) toggleSection(secId);
		c.card.scrollIntoView({ behavior: 'smooth', block: 'center' });
		c.card.classList.remove('flash');
		void c.card.offsetWidth;
		c.card.classList.add('flash');
	}

	// ------------------------------------------------------------ layout

	function buildLayout() {
		var root = $('sections'), toc = $('toc');
		root.innerHTML = '';
		toc.innerHTML = '';
		state.charts = {};
		var groups = state.manifest.groups || {};
		SECTIONS.forEach(function (sec) {
			var ids = groups[sec.group];
			if (!ids) return;
			var defs = sec.charts.filter(function (d) { return chartAvailable(d, ids); });
			if (!defs.length) return;
			var s = el('section', 'section' + (state.collapsed[sec.id] ? ' collapsed' : ''));
			s.id = 'sec-' + sec.id;
			var head = el('div', 'sec-head', '<h2>' + esc(sec.title) + '</h2><p>' + esc(sec.desc) + '</p>');
			var btn = el('button', null, state.collapsed[sec.id] ? 'Show' : 'Hide');
			btn.onclick = function () { toggleSection(sec.id); };
			head.appendChild(btn);
			s.appendChild(head);
			var grid = el('div', 'grid');
			defs.forEach(function (def) {
				def.group = sec.group;
				def.section = sec.id;
				grid.appendChild(makeCard(def));
			});
			// an odd number of half-width cards leaves a hole: let the last one span the row
			var half = defs.filter(function (d) { return !d.wide; });
			if (half.length % 2) state.charts[half[half.length - 1].id].card.classList.add('wide');
			s.appendChild(grid);
			root.appendChild(s);
			var a = el('a', null, esc(sec.title));
			a.href = '#sec-' + sec.id;
			a.onclick = function (e) {
				e.preventDefault();
				if (state.collapsed[sec.id]) toggleSection(sec.id);
				s.scrollIntoView({ behavior: 'smooth' });
			};
			toc.appendChild(a);
		});
	}

	function toggleSection(id) {
		state.collapsed[id] = !state.collapsed[id];
		save('g1090ui-collapsed', state.collapsed);
		var s = $('sec-' + id);
		if (!s) return;
		s.classList.toggle('collapsed', !!state.collapsed[id]);
		s.querySelector('.sec-head button').textContent = state.collapsed[id] ? 'Show' : 'Hide';
		if (!state.collapsed[id]) render();
	}

	var INFO_SVG = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.2"/></svg>';

	function makeCard(def) {
		var card = el('div', 'card' + (def.wide ? ' wide' : ''));
		card.id = 'card-' + def.id;
		var head = el('div', 'card-head');
		var t = el('div');
		var ttl = el('div', 'card-ttl', '<h3>' + esc(def.title) + '</h3>');
		var ib = el('button', 'info-btn', INFO_SVG);
		ib.title = 'What does this chart show?';
		ib.setAttribute('aria-label', 'About ' + def.title);
		ib.setAttribute('aria-expanded', 'false');
		ib.onclick = function (e) { e.stopPropagation(); openInfo(def, ib); };
		ttl.appendChild(ib);
		t.appendChild(ttl);
		var unitEl = el('div', 'card-unit', def.unit ? esc(def.unit) : '&nbsp;');
		t.appendChild(unitEl);
		head.appendChild(t);
		var chipsEl = el('div', 'chips');
		head.appendChild(chipsEl);
		var tools = el('div', 'card-tools');
		if (def.overlay) {
			var lab = el('label', 'toggle', '<input type="checkbox"' + (settings.overlay ? ' checked' : '') + '> Compare to last week');
			lab.title = 'Shows the same time of day over the previous 7 days (ranges up to 48 hours)';
			lab.querySelector('input').onchange = function (e) {
				settings.overlay = e.target.checked;
				save('g1090ui-overlay', settings.overlay);
				render();
			};
			tools.appendChild(lab);
		}
		var csv = el('button', 'icon-btn', '<svg viewBox="0 0 24 24"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14"/></svg>');
		csv.title = 'Download this data (CSV)';
		csv.onclick = function () { downloadCsv(def.id); };
		tools.appendChild(csv);
		var exp = el('button', 'icon-btn', '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>');
		exp.title = 'Full screen';
		exp.onclick = function () { toggleExpand(def.id); };
		tools.appendChild(exp);
		head.appendChild(tools);
		card.appendChild(head);
		var chartEl = el('div', 'chart');
		card.appendChild(chartEl);
		var legend = el('div', 'legend');
		card.appendChild(legend);
		state.charts[def.id] = { def: def, card: card, el: chartEl, chips: chipsEl, unit: unitEl, legend: legend, u: null, legendItems: [] };
		return card;
	}

	var expanded = null;
	function toggleExpand(id) {
		if (expanded) {
			var was = expanded;
			was.c.card.classList.remove('expanded');
			was.bd.remove();
			expanded = null;
			resizeChart(was.c);
			if (was.c.def.id === id) return;
		}
		var c = state.charts[id];
		var bd = el('div', 'backdrop');
		bd.onclick = function () { toggleExpand(id); };
		document.body.appendChild(bd);
		c.card.classList.add('expanded');
		expanded = { c: c, bd: bd };
		resizeChart(c);
	}

	function chartHeight(c) {
		if (expanded && expanded.c === c) return Math.max(260, c.card.clientHeight - 120 - c.legend.offsetHeight);
		return c.def.height || 220;
	}
	function resizeChart(c) {
		if (!c || !c.u) return;
		var w = c.el.clientWidth;
		if (w > 0) c.u.setSize({ width: w, height: chartHeight(c) });
	}

	// ------------------------------------------------------------ popovers

	var openPopEl = null, openAnchor = null;

	function openPop(pop, anchor, align) {
		closePop();
		pop.hidden = false;
		openPopEl = pop;
		openAnchor = anchor;
		anchor.setAttribute('aria-expanded', 'true');
		var r = anchor.getBoundingClientRect();
		var pw = pop.offsetWidth, ph = pop.offsetHeight;
		var x = align === 'right' ? r.right - pw : align === 'center' ? r.left + r.width / 2 - pw / 2 : r.left;
		x = Math.max(8, Math.min(x, window.innerWidth - pw - 8));
		var y = r.bottom + 8;
		if (y + ph > window.innerHeight - 8 && r.top - ph - 8 > 8) y = r.top - ph - 8;
		pop.style.left = x + 'px';
		pop.style.top = Math.max(8, y) + 'px';
	}
	function closePop() {
		if (!openPopEl) return;
		openPopEl.hidden = true;
		if (openAnchor) openAnchor.setAttribute('aria-expanded', 'false');
		openPopEl = openAnchor = null;
	}
	document.addEventListener('mousedown', function (e) {
		if (openPopEl && !openPopEl.contains(e.target) && !(openAnchor && openAnchor.contains(e.target))) closePop();
	});
	document.addEventListener('keydown', function (e) {
		if (e.key !== 'Escape') return;
		if (openPopEl) closePop();
		else if (expanded) toggleExpand(expanded.c.def.id);
	});
	window.addEventListener('scroll', function () {
		if (openPopEl && openPopEl.id === 'info-pop') closePop();
	}, { passive: true });

	function tierFor(seconds) {
		var tiers = tiersFinestFirst();
		for (var i = 0; i < tiers.length; i++) if (tiers[i].span * 1.01 >= seconds) return tiers[i];
		return tiers[tiers.length - 1];
	}

	function openRange() {
		var pop = $('range-pop');
		if (openPopEl === pop) { closePop(); return; }
		var html = '<div class="range-cols">';
		PRESET_GROUPS.forEach(function (g) {
			html += '<div><h4>' + esc(g[0]) + '</h4>';
			g[1].forEach(function (p) {
				var secs = parseDuration(p[0]);
				var t = secs === 'all' ? tiersFinestFirst().slice(-1)[0] : tierFor(secs);
				var detail = secs === 'all' ? 'full history' : t ? fmtStep(t.step) + ' detail' : '';
				html += '<button class="preset' + (state.preset === p[0] ? ' on' : '') + '" data-key="' + p[0] + '"><span>' + esc(p[1]) + '</span><span class="d">' + esc(detail) + '</span></button>';
			});
			html += '</div>';
		});
		html += '</div><form class="custom" id="custom-form"><h4>Custom range</h4>' +
			'<label class="field">From<input type="datetime-local" id="custom-from" required></label>' +
			'<label class="field">To<input type="datetime-local" id="custom-to" required></label>' +
			'<button class="btn primary" type="submit">Show</button>' +
			'<p class="res-note">Detail is highest for recent data: every minute for 2 days, every 3 minutes for 8 days, every 15 minutes for a month, then gradually coarser for older data.</p></form>';
		pop.innerHTML = html;
		Array.prototype.forEach.call(pop.querySelectorAll('.preset'), function (b) {
			b.onclick = function () { closePop(); setPreset(b.dataset.key); };
		});
		$('custom-from').value = toLocalInput(state.from);
		$('custom-to').value = toLocalInput(state.to);
		$('custom-form').onsubmit = function (e) {
			e.preventDefault();
			var f = Math.floor(new Date($('custom-from').value).getTime() / 1000);
			var t = Math.floor(new Date($('custom-to').value).getTime() / 1000);
			if (!(t > f)) return;
			closePop();
			state.history = [];
			zoomTo(f, t);
		};
		openPop(pop, $('btn-range'), 'center');
	}

	function seg(name, options, current) {
		return '<div class="seg" data-name="' + name + '">' + options.map(function (o) {
			return '<button type="button" data-val="' + o[0] + '" class="' + (String(current) === String(o[0]) ? 'on' : '') + '">' + esc(o[1]) + '</button>';
		}).join('') + '</div>';
	}

	function openSettings() {
		var pop = $('settings-pop');
		if (openPopEl === pop) { closePop(); return; }
		var classic = cfg().classic_url || '/graphs1090/';
		pop.innerHTML =
			'<div class="set-row"><div class="lbl">Theme</div>' + seg('theme', [['system', 'Automatic'], ['light', 'Light'], ['dark', 'Dark']], settings.theme) + '</div>' +
			'<div class="set-row"><div class="lbl">Smoothing</div>' + seg('smooth', [['off', 'Off'], ['light', 'Light'], ['strong', 'Strong']], settings.smooth) +
			'<div class="help">Averages out minute-to-minute jitter so trends are easier to read. Tooltips then show the smoothed values; summary numbers always use the real data.</div></div>' +
			'<div class="set-row"><div class="lbl">Layout</div>' + seg('oneCol', [['false', 'Two columns'], ['true', 'One column']], settings.oneCol) + '</div>' +
			'<div class="set-row"><label class="switch">Show detailed lines by default<input type="checkbox" id="set-adv"' + (settings.showAdv ? ' checked' : '') + '></label>' +
			'<div class="help">Some charts hide rarely needed lines (such as closest distance) until you click them in the legend.</div>' +
			'<div style="margin-top:8px"><button class="link-btn" id="set-reset">Reset shown / hidden lines</button></div></div>' +
			'<div class="set-row"><a href="' + esc(classic) + '">Open the classic graphs1090 page →</a></div>';
		Array.prototype.forEach.call(pop.querySelectorAll('.seg'), function (s) {
			s.onclick = function (e) {
				var b = e.target.closest('button');
				if (!b) return;
				Array.prototype.forEach.call(s.children, function (c) { c.classList.toggle('on', c === b); });
				applySetting(s.dataset.name, b.dataset.val);
			};
		});
		$('set-adv').onchange = function (e) { settings.showAdv = e.target.checked; save('g1090ui-adv', settings.showAdv); render(); };
		$('set-reset').onclick = function () { state.vis = {}; save('g1090ui-vis', state.vis); render(); };
		openPop(pop, $('btn-settings'), 'right');
	}

	function applyTheme() {
		var root = document.documentElement;
		if (settings.theme === 'light' || settings.theme === 'dark') root.setAttribute('data-theme', settings.theme);
		else if (cfg().colorscheme === 'dark' && settings.theme === 'system' && !load('g1090ui-theme', null, true)) root.setAttribute('data-theme', 'dark');
		else root.removeAttribute('data-theme');
	}

	function applySetting(name, val) {
		if (name === 'theme') {
			settings.theme = val;
			save('g1090ui-theme', val, true);
			applyTheme();
			render();
		} else if (name === 'smooth') {
			settings.smooth = val;
			save('g1090ui-smooth', val);
			render();
		} else if (name === 'oneCol') {
			settings.oneCol = val === 'true';
			save('g1090ui-onecol', settings.oneCol);
			document.body.classList.toggle('one-col', settings.oneCol);
			requestAnimationFrame(function () { Object.keys(state.charts).forEach(function (id) { resizeChart(state.charts[id]); }); });
		}
	}

	function openInfo(def, anchor) {
		var pop = $('info-pop');
		if (openPopEl === pop && openAnchor === anchor) { closePop(); return; }
		var c = state.charts[def.id];
		var html = '<h3>' + esc(def.title) + '</h3><p>' + esc(def.info || '') + '</p>';
		if (def.tip) html += '<div class="tip">' + esc(def.tip) + '</div>';
		if (c && c.legendItems.length) {
			html += '<h4>What the lines mean</h4><ul>';
			c.legendItems.forEach(function (it) {
				html += '<li><span class="sw" style="background:' + it.color + '"></span><span><b>' + esc(it.label) + '</b>' +
					(it.desc ? ' <span class="t">— ' + esc(it.desc) + '</span>' : '') + '</span></li>';
			});
			html += '</ul>';
		}
		var srcIds = def.srcFn ? def.srcFn() : (def.src || []);
		var sources = ((state.manifest.sources || {})[def.group]) || {};
		var shown = srcIds.filter(function (id) { return sources[id]; });
		if (shown.length) {
			html += '<h4>Source</h4><ul class="src">';
			shown.forEach(function (id) {
				var s = sources[id];
				html += '<li><code>' + esc(s.file) + '</code> · ' + esc(s.ds) + ' · ' + esc(s.cf.toLowerCase()) +
					(SOURCE_NOTES[id] ? '<br>' + esc(SOURCE_NOTES[id]) : '') + '</li>';
			});
			html += '</ul>';
			if (def.calc) html += '<div class="src calc">' + esc(def.calc) + '</div>';
		}
		var smooth = settings.smooth === 'off' ? 'off' : settings.smooth;
		html += '<div class="meta-line">collectd RRD files in <code>' + esc(state.manifest.db || '') + '</code>, read by graphs1090-ui. ' +
			'Showing ' + fmtStep(state.step) + ' data points · smoothing ' + smooth + '.</div>';
		pop.innerHTML = html;
		openPop(pop, anchor, 'left');
	}

	// ------------------------------------------------------------ uPlot

	var hoverChart = null;
	var tooltip = $('tooltip');

	function tooltipPlugin(meta) {
		function hide() { tooltip.hidden = true; }
		return {
			hooks: {
				init: function (u) {
					u.over.addEventListener('mouseenter', function () { hoverChart = u; });
					u.over.addEventListener('mouseleave', function () { if (hoverChart === u) hoverChart = null; hide(); });
				},
				setCursor: function (u) {
					if (hoverChart !== u) return;
					var idx = u.cursor.idx;
					if (idx == null || u.cursor.left < 0) { hide(); return; }
					var t = u.data[0][idx];
					var html = '<div class="t">' + esc(fmtTime(t, { year: state.to - state.from > 300 * DAY })) + '</div>';
					meta.rows.forEach(function (r) {
						if (!u.series[r.idx].show) return;
						var val;
						if (r.band) {
							var lo = r.lo[idx], hi = r.hi[idx];
							if (lo == null || hi == null) return;
							val = meta.tip(lo) + ' – ' + meta.tip(hi);
						} else {
							var v = r.raw ? r.raw[idx] : u.data[r.idx][idx];
							if (v == null) return;
							val = meta.tip(v);
						}
						html += '<div class="r"><span class="sw" style="background:' + r.color + '"></span><span class="n">' +
							esc(r.label) + '</span><span class="val">' + esc(val) + '</span></div>';
					});
					tooltip.innerHTML = html;
					tooltip.hidden = false;
					var rect = u.over.getBoundingClientRect();
					var x = rect.left + u.cursor.left + 16, y = rect.top + u.cursor.top + 12;
					var tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
					if (x + tw > window.innerWidth - 8) x = rect.left + u.cursor.left - tw - 16;
					if (y + th > window.innerHeight - 8) y = window.innerHeight - th - 8;
					tooltip.style.left = Math.max(8, x) + 'px';
					tooltip.style.top = Math.max(8, y) + 'px';
				},
			},
		};
	}

	function yRange(c) {
		return function (u, dmin, dmax) {
			if (dmin == null || !isFinite(dmin)) { dmin = c.min != null ? c.min : 0; dmax = dmin + 1; }
			var lo = dmin, hi = dmax;
			if (c.softMin != null) lo = Math.min(lo, c.softMin);
			if (c.softMax != null) hi = Math.max(hi, c.softMax);
			var pad = (hi - lo) * 0.08 || 1;
			if (c.mirror) { hi = Math.max(Math.abs(lo), Math.abs(hi)) + pad; return [-hi, hi]; }
			return [c.min != null ? c.min : lo - pad, c.max != null ? c.max : hi + pad];
		};
	}

	function gradFill(color) {
		return function (u) {
			var g = u.ctx.createLinearGradient(0, u.bbox.top, 0, u.bbox.top + u.bbox.height);
			g.addColorStop(0, alpha(color, 0.26));
			g.addColorStop(1, alpha(color, 0.02));
			return g;
		};
	}

	function smoothHalf(n) {
		if (settings.smooth === 'light') return Math.round(n / 300);
		if (settings.smooth === 'strong') return Math.round(n / 90);
		return 0;
	}

	function isVisible(chartId, label, adv) {
		var v = state.vis[chartId];
		if (v && label in v) return v[label];
		return !(adv && !settings.showAdv);
	}

	function drawChart(c, view, ctx) {
		var spec = c.def.build(view, ctx);
		var grid = cssVar('--grid'), muted = cssVar('--muted');
		var fmt = spec.fmt || function (x) { return fmtNum(x); };
		var tip = spec.tip || fmt;
		var half = smoothHalf(view.x.length);
		var sm = function (a, skip) { return skip ? a : smoothArr(a, half); };
		var spline = half > 0 && uPlot.paths && uPlot.paths.spline ? uPlot.paths.spline() : null;

		// summary chips
		c.chips.innerHTML = (spec.chips || []).map(function (ch) {
			return '<div class="chip"><span class="k">' + esc(ch[0]) + '</span><span class="v">' + esc(ch[1]) +
				(ch[2] ? '<small>' + esc(ch[2]) + '</small>' : '') + '</span></div>';
		}).join('');
		if (c.def.id === 'range' || c.def.id === 'uat_range') c.unit.textContent = rangeUnit().u === 'nm' ? 'nautical miles' : rangeUnit().u === 'mi' ? 'miles' : 'kilometres';
		if (c.def.id === 'temp') c.unit.textContent = tempUnit() === '°F' ? 'degrees Fahrenheit' : 'degrees Celsius';

		var data = [view.x], series = [{}], bands = [], rows = [], legendItems = [];
		(spec.bands || []).forEach(function (b) {
			if (!any(b.hi) || !any(b.lo)) return;
			var hiIdx = data.length, hi = sm(b.hi), lo = sm(b.lo);
			data.push(hi, lo);
			var show = isVisible(c.def.id, b.label, b.adv);
			series.push({ label: b.label + ' high', stroke: 'transparent', width: 0, points: { show: false }, show: show });
			series.push({ label: b.label + ' low', stroke: 'transparent', width: 0, points: { show: false }, show: show });
			bands.push({ series: [hiIdx, hiIdx + 1], fill: alpha(b.color, b.a || 0.2) });
			var sw = alpha(b.color, Math.min(1, (b.a || 0.2) * 2.8));
			rows.push({ idx: hiIdx, band: true, hi: hi, lo: lo, label: b.label, color: sw });
			legendItems.push({ label: b.label, idxs: [hiIdx, hiIdx + 1], color: sw, desc: b.desc, show: show });
		});
		spec.lines.forEach(function (l) {
			if (!any(l.data)) return;
			var idx = data.length;
			data.push(sm(l.data, l.nosmooth));
			var show = isVisible(c.def.id, l.label, l.adv);
			var s = { label: l.label, stroke: l.color, width: l.width || 1.5, points: { show: false }, show: show };
			if (l.dash) s.dash = l.dash;
			if (l.solid) { s.fill = tint(l.color, l.a || 0.78); s.width = 1; s.stroke = tint(l.color, Math.min(1, (l.a || 0.78) + 0.2)); }
			else if (l.grad) s.fill = gradFill(l.color);
			else if (l.fill) s.fill = alpha(l.color, l.fill);
			if (spline && !l.nosmooth) s.paths = spline;
			series.push(s);
			var col = l.solid ? tint(l.color, l.a || 0.78) : l.color;
			rows.push({ idx: idx, raw: l.raw ? sm(l.raw, l.nosmooth) : null, label: l.label, color: col });
			legendItems.push({ label: l.label, idxs: [idx], color: col, desc: l.desc, show: show, dash: !!l.dash });
		});
		c.legendItems = legendItems;

		if (c.u) { c.u.destroy(); c.u = null; }
		c.el.innerHTML = '';
		c.legend.innerHTML = '';
		if (data.length < 2 || !view.x.length) {
			c.el.appendChild(el('div', 'empty', 'No data for this time range'));
			return;
		}

		var opts = {
			width: c.el.clientWidth || 600,
			height: chartHeight(c),
			legend: { show: false },
			cursor: {
				sync: { key: 'g1090ui' },
				drag: { x: true, y: false, setScale: false },
				points: { size: 7, width: 2 },
				bind: { dblclick: function () { return function () { zoomOut(); return null; }; } },
			},
			select: { show: true },
			scales: { x: { time: true }, y: { range: yRange(spec.y || {}) } },
			axes: [
				{ stroke: muted, grid: { stroke: grid, width: 1 }, ticks: { show: false }, space: 80, font: '11px system-ui, sans-serif', gap: 6 },
				{
					stroke: muted, grid: { stroke: grid, width: 1 }, ticks: { show: false }, size: 52, space: 34, gap: 6,
					font: '11px system-ui, sans-serif',
					values: function (u, vals) { return vals.map(fmt); },
					incrs: spec.bytes ? BYTE_INCRS : undefined,
				},
			],
			series: series,
			bands: bands,
			plugins: [tooltipPlugin({ rows: rows, tip: tip })],
			hooks: {
				setSelect: [function (u) {
					if (u.select.width < 4) return;
					var a = u.posToVal(u.select.left, 'x'), b = u.posToVal(u.select.left + u.select.width, 'x');
					u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
					zoomTo(Math.floor(a), Math.ceil(b));
				}],
			},
		};
		c.u = new uPlot(opts, data, c.el);

		legendItems.forEach(function (it) {
			var b = el('button', 'lg' + (it.show ? '' : ' off'));
			b.type = 'button';
			b.innerHTML = '<span class="sw" style="background:' + (it.dash ? 'repeating-linear-gradient(90deg,' + it.color + ' 0 3px,transparent 3px 5px)' : it.color) + '"></span>' + esc(it.label);
			b.title = (it.desc ? it.desc + '\n' : '') + 'Click to ' + (it.show ? 'hide' : 'show');
			b.onclick = function () {
				var show = b.classList.contains('off');
				var v = state.vis[c.def.id] = state.vis[c.def.id] || {};
				v[it.label] = show;
				save('g1090ui-vis', state.vis);
				it.show = show;
				b.classList.toggle('off', !show);
				b.title = (it.desc ? it.desc + '\n' : '') + 'Click to ' + (show ? 'hide' : 'show');
				it.idxs.forEach(function (i) { c.u.setSeries(i, { show: show }); });
			};
			c.legend.appendChild(b);
		});
		c.csv = { x: view.x, rows: rows, data: data };
	}

	function downloadCsv(id) {
		var c = state.charts[id];
		if (!c || !c.csv) return;
		var cols = [];
		c.csv.rows.forEach(function (r) {
			if (r.band) { cols.push({ name: r.label + ' low', a: r.lo }); cols.push({ name: r.label + ' high', a: r.hi }); }
			else cols.push({ name: r.label, a: r.raw || c.csv.data[r.idx] });
		});
		var lines = ['time,' + cols.map(function (col) { return '"' + col.name.replace(/"/g, '""') + '"'; }).join(',')];
		c.csv.x.forEach(function (t, i) {
			lines.push(new Date(t * 1000).toISOString() + ',' + cols.map(function (col) {
				var v = col.a[i];
				return v == null ? '' : +v.toPrecision(6);
			}).join(','));
		});
		var a = document.createElement('a');
		a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
		a.download = 'graphs1090-' + id + '-' + new Date(state.from * 1000).toISOString().slice(0, 16).replace(':', '') + '.csv';
		document.body.appendChild(a);
		a.click();
		setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
	}

	// ------------------------------------------------------------ range handling

	function setPreset(key) {
		state.preset = key;
		state.history = [];
		refresh();
	}
	function zoomTo(from, to) {
		if (to - from < 300) { var mid = (from + to) / 2; from = mid - 150; to = mid + 150; }
		state.history.push({ preset: state.preset, from: state.from, to: state.to });
		state.preset = null;
		state.from = Math.round(from);
		state.to = Math.min(Math.round(to), now());
		refresh();
	}
	function zoomOut() {
		var prev = state.history.pop();
		if (prev) {
			state.preset = prev.preset;
			state.from = prev.from;
			state.to = prev.to;
		} else {
			var span = state.to - state.from, mid = (state.from + state.to) / 2;
			state.preset = null;
			state.from = Math.round(mid - span);
			state.to = Math.min(now(), Math.round(mid + span));
		}
		refresh();
	}
	function durationKey(span) {
		var all = [];
		PRESET_GROUPS.forEach(function (g) { g[1].forEach(function (p) { all.push(p[0]); }); });
		for (var i = 0; i < all.length; i++) if (parseDuration(all[i]) === span) return all[i];
		if (span % DAY === 0) return span / DAY + 'd';
		if (span % 3600 === 0) return span / 3600 + 'h';
		return Math.max(1, Math.round(span / 60)) + 'm';
	}
	function shift(dir) {
		var span = state.to - state.from, n = now();
		var from = state.from + dir * span, to = state.to + dir * span;
		if (to >= n - 60) {
			state.preset = state.preset || durationKey(span);
			state.from = n - span;
			state.to = n;
		} else {
			state.preset = null;
			state.from = from;
			state.to = to;
		}
		refresh();
	}
	function resolveRange() {
		if (!state.preset) return;
		var n = now(), secs = parseDuration(state.preset);
		if (secs === 'all') {
			var t = tiersFinestFirst();
			secs = t.length ? t[t.length - 1].span : 3650 * DAY;
		}
		if (!secs) { state.preset = '24h'; secs = DAY; }
		state.from = n - secs;
		state.to = n;
	}
	function syncUrl() {
		var q = state.preset ? '?range=' + encodeURIComponent(state.preset) : '?from=' + state.from + '&to=' + state.to;
		if (location.search !== q) history.replaceState(null, '', location.pathname + q + location.hash);
	}
	function readUrl() {
		var p = new URLSearchParams(location.search);
		var r = p.get('range') || p.get('timeframe');
		if (r) {
			r = LEGACY[r] || r;
			if (r.toLowerCase() === 'all') r = 'all';
			if (parseDuration(r)) state.preset = r;
		}
		var f = parseInt(p.get('from'), 10), t = parseInt(p.get('to'), 10);
		if (f && t && t > f) { state.preset = null; state.from = f; state.to = t; }
	}

	function updateRangeUi() {
		var span = state.to - state.from;
		var yr = span > 200 * DAY || new Date(state.from * 1000).getFullYear() !== new Date().getFullYear();
		var dateOnly = span > 20 * DAY;
		var title, subtxt;
		if (state.preset) {
			title = presetLabel(state.preset);
			subtxt = fmtTime(state.from, { year: yr, dateOnly: dateOnly }) + ' → now';
		} else {
			title = fmtTime(state.from, { year: yr, dateOnly: dateOnly }) + ' – ' + fmtTime(state.to, { year: yr, dateOnly: dateOnly });
			subtxt = fmtSpan(span);
		}
		subtxt += ' · ' + fmtStep(state.step) + ' detail';
		$('range-title').textContent = title;
		$('range-sub').textContent = subtxt;
		$('btn-next').disabled = !!state.preset;
		$('btn-live').classList.toggle('on', !!state.preset);
		$('btn-live').title = state.preset ? 'Following the latest data' : 'Jump back to the latest data';
	}

	function updateStatus(ok) {
		var dot = $('status-dot'), txt = $('status-text');
		var updated = 0;
		if (ok && state.manifest) (state.manifest.tiers || []).forEach(function (t) { if (t.updated > updated) updated = t.updated; });
		if (!updated) { dot.className = 'dot error'; txt.textContent = 'No data yet'; return; }
		var fresh = now() - updated < 600;
		dot.className = 'dot ' + (fresh ? 'live' : 'stale');
		txt.textContent = (fresh ? 'Live' : 'Not updating') + ' · updated ' + fmtAgo(updated);
		txt.title = 'Last data export: ' + fmtTime(updated, { year: true });
	}

	function updateFooter() {
		var m = state.manifest, classic = cfg().classic_url || '/graphs1090/';
		$('foot').innerHTML =
			'Data: collectd RRD files in <code>' + esc(m.db || '') + '</code>, collected by graphs1090 and read by graphs1090-ui ' + esc(m.version || '') + '.<br>' +
			'Units, title and colour scheme come from <code>/etc/default/graphs1090</code>; page settings from <code>/etc/default/graphs1090-ui</code>.<br>' +
			'Showing ' + fmtStep(state.step) + ' data points. <a href="' + esc(classic) + '">Classic graphs1090 page</a>';
	}

	// ------------------------------------------------------------ main render

	var renderToken = 0;

	function refresh() {
		if (!state.manifest) return;
		resolveRange();
		syncUrl();
		render();
	}

	function render() {
		var token = ++renderToken;
		var tier = pickTier(state.from);
		if (!tier) return;
		state.tier = tier;
		state.step = tier.step;
		updateRangeUi();
		var groups = Object.keys(state.manifest.groups || {});
		var span = state.to - state.from;
		var wantOverlay = settings.overlay && span <= 2 * DAY + 60 && state.to > now() - 8 * DAY;
		var t8 = (state.manifest.tiers || []).filter(function (t) { return t.name === '8d' && t.updated > 0; })[0];
		var jobs = groups.map(function (g) { return loadGroup(g, tier); });
		jobs.push(wantOverlay && t8 ? loadGroup('adsb', t8) : Promise.resolve(null));
		Promise.all(jobs).then(function (res) {
			if (token !== renderToken) return;
			var d8 = res.pop();
			var views = {}, first = null;
			groups.forEach(function (g, i) { if (res[i]) { views[g] = res[i]; first = first || res[i]; } });
			if (first) state.step = first.step;
			if (state.preset === 'all' && views.adsb) trimToData(views.adsb);
			Object.keys(views).forEach(function (g) { views[g] = makeView(views[g], state.from, state.to); });
			updateRangeUi();
			updateStatus(true);
			updateFooter();
			renderKpis(views);
			var ctx = { d8: d8, overlayOn: wantOverlay, hasAirspy: !!(views.adsb && views.adsb.has('cpu_airspy')) };
			Object.keys(state.charts).forEach(function (id) {
				var c = state.charts[id];
				if (state.collapsed[c.def.section]) return;
				var v = views[c.def.group];
				if (!v) return;
				try { drawChart(c, v, ctx); }
				catch (e) {
					console.error('chart ' + id, e);
					c.el.innerHTML = '<div class="empty">Could not draw this chart</div>';
				}
			});
			showNotice(null);
		}).catch(function (e) {
			console.error(e);
			showNotice('Could not load the graph data: ' + esc(e.message));
		});
	}

	function trimToData(data) {
		var first = data.n;
		['ac_total', 'msg_local'].forEach(function (id) {
			var a = data.cols[id];
			if (!a) return;
			for (var i = 0; i < a.length && i < first; i++) if (a[i] != null) { first = i; break; }
		});
		if (first < data.n) state.from = Math.max(state.from, data.start + (first - 1) * data.step);
	}

	function showNotice(html) {
		var n = $('notice');
		n.hidden = !html;
		if (html) n.innerHTML = html;
	}

	// ------------------------------------------------------------ controls

	function toLocalInput(t) {
		var d = new Date(t * 1000), pad = function (n) { return (n < 10 ? '0' : '') + n; };
		return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
	}

	function bindControls() {
		$('btn-prev').onclick = function () { shift(-1); };
		$('btn-next').onclick = function () { shift(1); };
		$('btn-live').onclick = function () {
			state.preset = state.preset || durationKey(state.to - state.from);
			state.history = [];
			refresh();
		};
		$('btn-range').onclick = function (e) { e.stopPropagation(); openRange(); };
		$('btn-settings').onclick = function (e) { e.stopPropagation(); openSettings(); };
		document.body.classList.toggle('one-col', !!settings.oneCol);
		var rt;
		window.addEventListener('resize', function () {
			clearTimeout(rt);
			rt = setTimeout(function () { Object.keys(state.charts).forEach(function (id) { resizeChart(state.charts[id]); }); }, 100);
		});
		document.addEventListener('visibilitychange', function () {
			if (!document.hidden && state.preset) poll();
		});
		if (window.matchMedia) {
			matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () { if (settings.theme === 'system') render(); });
		}
	}

	function poll() {
		if (document.hidden || !state.manifest) return;
		getJSON('manifest.json').then(function (m) {
			state.manifest = m;
			if (state.preset) refresh(); else updateStatus(true);
		}).catch(function () { updateStatus(false); });
	}

	function init() {
		getJSON('manifest.json').then(function (m) {
			state.manifest = m;
			var c = cfg();
			if (c.title) document.title = c.title;
			if (c.header) $('page-header').textContent = c.header;
			$('classic-link').href = c.classic_url || '/graphs1090/';
			applyTheme();
			if (!tiersFinestFirst().length) {
				updateStatus(false);
				showNotice('graphs1090-ui is running but has not exported any data yet. ' +
					(Object.keys(m.groups || {}).length ? 'The first export takes up to a minute.' : 'No graphs1090 data was found in <code>' + esc(m.db || '') + '</code>. Is graphs1090 installed and collectd running?'));
				state.manifest = null;
				setTimeout(init, 20000);
				return;
			}
			buildLayout();
			refresh();
		}).catch(function () {
			updateStatus(false);
			showNotice('Could not reach the graphs1090-ui data. Check that the service is running: <code>sudo systemctl status graphs1090-ui</code>');
			setTimeout(init, 20000);
		});
	}

	bindControls();
	readUrl();
	init();
	setInterval(poll, 30000);
	setInterval(function () { if (state.manifest) updateStatus(true); }, 15000);
})();
