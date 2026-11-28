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
	var STALE_AFTER = 300; // the 1-minute data is exported every 2 minutes

	var PRESET_GROUPS = [
		['Recent', [['1h', 'Last hour'], ['3h', 'Last 3 hours'], ['6h', 'Last 6 hours'], ['12h', 'Last 12 hours'], ['24h', 'Last 24 hours'], ['48h', 'Last 48 hours']]],
		['Days', [['7d', 'Last 7 days'], ['14d', 'Last 14 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']]],
		['Long term', [['6mo', 'Last 6 months'], ['1y', 'Last year'], ['2y', 'Last 2 years'], ['3y', 'Last 3 years'], ['5y', 'Last 5 years'], ['all', 'All time']]],
	];
	var LEGACY = { '180d': '6mo', '365d': '1y', '730d': '2y', '1095d': '3y', '1825d': '5y', '3650d': '10y' };

	var settings = {
		smooth: load('g1090ui-smooth2', 'off'),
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
		step: 60,
		offline: false,
	};

	// ------------------------------------------------------------ icons (Lucide, ISC licence)

	var ICONS = {
		activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
		plane: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
		crosshair: '<circle cx="12" cy="12" r="10"/><path d="M22 12h-4M6 12H2M12 6V2M12 22v-4"/>',
		signal: '<path d="M2 20h.01M7 20v-4M12 20v-8M17 20V8M22 4v16"/>',
		pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
		thermometer: '<path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/>',
		route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
		gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
		trending: '<path d="M22 7 13.5 15.5 8.5 10.5 2 17"/><path d="M16 7h6v6"/>',
		radio: '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5M19.1 4.9C23 8.8 23 15.1 19.1 19.1"/>',
		cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
		layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65M22 12.65l-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
		memory: '<path d="M6 19v-3M10 19v-3M14 19v-3M18 19v-3M8 11V9M16 11V9M12 11V9M2 15h20"/><path d="M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1.1a2 2 0 0 0 0 3.84V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5.06a2 2 0 0 0 0-3.84Z"/>',
		drive: '<path d="M22 12H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><path d="M6 16h.01M10 16h.01"/>',
		updown: '<path d="m3 16 4 4 4-4M7 20V4M21 8l-4-4-4 4M17 4v16"/>',
		network: '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3M12 12V8"/>',
		info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
		download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
		maximize: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
		sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2m-7.07-14.07 1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
		moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
		alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
		waves: '<path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/>',
		server: '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01M6 18h.01"/>',
	};
	function icon(name, cls) {
		return '<svg class="i' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
	}

	// ------------------------------------------------------------ utils

	function load(key, dflt) {
		try {
			var v = localStorage.getItem(key);
			return v == null ? dflt : JSON.parse(v);
		} catch (e) { return dflt; }
	}
	function save(key, v) {
		try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {}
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
	function each(list, f) { Array.prototype.forEach.call(list, f); }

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
		return s ? 'Last ' + fmtDur(s) : key;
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
		var a = hexToRgb(hex), b = hexToRgb(cssVar('--panel'));
		return 'rgb(' + a.map(function (v, i) { return Math.round(v * amount + b[i] * (1 - amount)); }).join(',') + ')';
	}

	// ---- formatting ("-" for anything missing)

	function fmtNum(v, dp) {
		if (v == null || !isFinite(v)) return '-';
		var a = Math.abs(v);
		if (dp == null) dp = a >= 100 ? 0 : a >= 10 ? 1 : 2;
		if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 1 : 2) + 'M';
		if (a >= 1e4) return (v / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'k';
		if (a >= 1000 && dp === 0) return Math.round(v).toLocaleString('en-US');
		return v.toFixed(dp);
	}
	function fmtBytes(v, dp) {
		if (v == null || !isFinite(v)) return '-';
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
		var o = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
		if (opts.year) o.year = 'numeric';
		if (opts.dateOnly) { delete o.hour; delete o.minute; }
		return new Date(t * 1000).toLocaleString(undefined, o);
	}
	function fmtClock(t) { return new Date(t * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
	// compact duration: 42s, 3m 10s, 1h 32m, 6d 4h
	function fmtAge(s) {
		s = Math.max(0, Math.round(s));
		if (s < 60) return s + 's';
		if (s < 3600) return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
		if (s < DAY) return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
		return Math.floor(s / DAY) + 'd ' + Math.floor((s % DAY) / 3600) + 'h';
	}
	function fmtDur(s) {
		if (s < 2 * 3600) return Math.round(s / 60) + ' minutes';
		if (s < 3 * DAY) return +(s / 3600).toFixed(1) + ' hours';
		if (s < 120 * DAY) return +(s / DAY).toFixed(1) + ' days';
		if (s < 2 * 365 * DAY) return +(s / (30.4 * DAY)).toFixed(1) + ' months';
		return +(s / (365 * DAY)).toFixed(1) + ' years';
	}
	function fmtStep(s) {
		if (s < 120) return '1 min';
		if (s < 3600) return Math.round(s / 60) + ' min';
		if (s < 2 * DAY) return '~' + +(s / 3600).toFixed(s < 36000 ? 1 : 0) + ' h';
		return '~' + Math.round(s / DAY) + ' days';
	}

	// ---- array math (null = no data, like rrdtool UNKN)

	function zip(arrs, f) {
		var n = 0;
		arrs.forEach(function (a) { if (a && a.length > n) n = a.length; });
		var out = new Array(n);
		for (var i = 0; i < n; i++) out[i] = f.apply(null, arrs.map(function (a) { return a ? a[i] : null; }));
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
	function p95(a) {
		if (!a) return null;
		var v = a.filter(function (x) { return x != null; }).sort(function (x, y) { return x - y; });
		return v.length ? v[Math.floor(0.95 * (v.length - 1))] : null;
	}
	function any(a) { return !!a && a.some(function (v) { return v != null; }); }

	// stat line under a chart: avg · p95 · peak · low, plus extras
	function sline(a, f, unit, extra) {
		var s = stats(a);
		return {
			items: [['avg', f(s.avg)], ['p95', f(p95(a))], ['peak', f(s.max)], ['low', f(s.min)]].concat(extra || []),
			unit: unit || '',
			now: f(s.last),
		};
	}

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
	function tierFor(seconds) {
		var tiers = tiersFinestFirst();
		for (var i = 0; i < tiers.length; i++) if (tiers[i].span * 1.01 >= seconds) return tiers[i];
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
		if (r === 'statute') return { k: 0.000621371, u: 'mi', name: 'statute miles' };
		if (r === 'metric') return { k: 0.001, u: 'km', name: 'kilometres' };
		return { k: 0.000539956803, u: 'nm', name: 'nautical miles' };
	}
	function tempConv(a) {
		var c = cfg(), div = c.temp_multiplier || 1000;
		return map(a, function (v) { v = v / div; return c.fahrenheit ? v * 1.8 + 32 : v; });
	}
	function tempUnit() { return cfg().fahrenheit ? '°F' : '°C'; }
	function tempC(v) { return cfg().fahrenheit ? (v - 32) / 1.8 : v; }

	// ------------------------------------------------------------ chart definitions
	//
	// build(view, ctx) returns
	//   lines: [{label, color, data, raw?, width?, fill?, grad?, solid?, dash?, desc, adv?, nosmooth?}]
	//   bands: [{label, color, hi, lo, a?, desc, adv?}]
	//   stat:  {items: [[label, value]], unit, now, nowUnit?, status?}
	//   y: {min, max, softMin, softMax, mirror}, fmt(v) axis labels, tip(v) tooltip values

	function C(n) { return cssVar('--s' + n); }
	function N() { return cssVar('--neutral'); }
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
				{ label: 'All aircraft', color: C(1), data: total, grad: true, desc: 'Every aircraft heard recently, with or without a position.' },
				{ label: 'ADS-B position', color: C(3), data: gps, desc: 'Aircraft broadcasting their own GPS position.' },
			];
			if (any(mlat)) lines.push({ label: 'MLAT position', color: C(7), data: mlat, desc: 'Position worked out by multilateration from several receivers.' });
			if (any(tisb)) lines.push({ label: 'TIS-B position', color: C(4), data: tisb, desc: 'Position relayed by ground stations (mostly USA).', adv: true });
			lines.push({ label: 'No position', color: C(8), data: sub(total, pos), desc: 'Heard, but no position known, e.g. older Mode S transponders.' });
			var peak = stats(v.col('ac_total_max')).max;
			var st = sline(total, f0, 'aircraft');
			if (peak != null) st.items[2] = ['peak', f0(peak)];
			return { lines: lines, y: { min: 0 }, fmt: f0, tip: f0, stat: st };
		};
	}

	function rangeChart(v) {
		var u = rangeUnit(), k = function (x) { return x * u.k; };
		var max = map(v.col('range_max'), k);
		return {
			lines: [
				{ label: 'Furthest', color: C(1), data: max, desc: 'The most distant aircraft position received.' },
				{ label: 'Median', color: N(), data: map(v.col('range_median'), k), desc: 'Half of all positions were closer than this.' },
				{ label: 'Closest', color: C(2), data: map(v.col('range_min'), k), desc: 'The nearest aircraft position received.', adv: true },
			],
			bands: [{ label: 'Middle 50%', color: C(3), hi: map(v.col('range_q3'), k), lo: map(v.col('range_q1'), k), a: 0.22, desc: 'Half of all positions fall inside this band (1st to 3rd quartile).' }],
			y: { min: 0 }, fmt: f0,
			tip: function (x) { return fmtNum(x, 1) + ' ' + u.u; },
			stat: sline(max, f0, u.u),
		};
	}

	function signalChart(isUat) {
		return function (v) {
			var median = v.col('sig_median'), signal = isUat ? null : v.col('sig_signal');
			var mes = zip([median, signal], function (m, s) { return m != null ? m : s; });
			var lines = [
				{ label: 'Loudest', color: C(1), data: v.col('sig_peak'), desc: 'Strongest message. Near 0 dBFS the receiver is close to overloading.' },
				{ label: 'Typical', color: N(), data: mes, desc: 'Median message level.' },
				{ label: 'Weakest', color: C(2), data: v.col('sig_min'), desc: 'Quietest message still decoded.' },
			];
			if (!isUat && v.has('sig_noise')) lines.push({ label: 'Noise floor', color: C(6), data: v.col('sig_noise'), desc: 'Background noise measured by the decoder. Lower is better.' });
			var fd = function (x) { return x == null || !isFinite(x) ? '-' : x.toFixed(1); };
			return {
				lines: lines,
				bands: [{ label: 'Middle 50%', color: C(3), hi: v.col('sig_q3'), lo: v.col('sig_q1'), a: 0.22, desc: 'Half of all messages fall in this level band.' }],
				y: { softMax: 0, softMin: -40 }, fmt: f0,
				tip: function (x) { return x.toFixed(1) + ' dBFS'; },
				stat: sline(mes, fd, 'dBFS', [['loudest', fd(stats(v.col('sig_peak')).max)]]),
			};
		};
	}

	function gainChart(v) {
		var g = v.col('gain'), s = stats(g);
		return {
			lines: [{ label: 'Gain', color: C(8), data: g, width: 2, desc: 'Receiver gain.', nosmooth: true }],
			y: {}, fmt: f1, tip: function (x) { return x.toFixed(1) + ' dB'; },
			stat: { items: [['low', f1(s.min)], ['high', f1(s.max)]], unit: 'dB', now: f1(s.last) },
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
			bands.push({ label: 'Last 7 days range', color: N(), hi: wk.hi, lo: wk.lo, a: 0.14, desc: 'Lowest to highest rate at this time of day over the previous 7 days.' });
			lines.push({ label: 'Last 7 days average', color: N(), data: wk.avg, dash: [5, 4], desc: 'Average rate at this time of day over the previous 7 days.' });
		}
		lines.push({ label: 'Messages', color: C(1), data: msgs, grad: true, desc: 'Messages decoded per second (local receiver plus network input).' });
		lines.push({ label: 'With position', color: C(3), data: v.col('msg_pos'), desc: 'Messages per second that carried a position.' });
		var strong = v.col('msg_strong');
		if (any(strong) && !ctx.hasAirspy) lines.push({ label: 'Very strong', color: C(8), data: strong, fill: 0.3, desc: 'Messages louder than -3 dBFS. Above about 5% of all messages suggests the gain is too high.' });
		var s = stats(msgs), ss = stats(strong), extra = [];
		if (ss.n && s.sum) extra.push(['very strong', (100 * ss.sum / s.sum).toFixed(1) + '%']);
		return { lines: lines, bands: bands, y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 0) + ' /s'; }, stat: sline(msgs, f0, 'msg/s', extra) };
	}

	function maximaChart(v) {
		var m = addnan(v.col('msg_local_max'), v.col('msg_remote_max')), p = v.col('msg_pos_max');
		return {
			lines: [
				{ label: 'Peak messages', color: C(1), data: m, desc: 'Highest one-second message rate in each period.' },
				{ label: 'Peak positions', color: C(3), data: p, desc: 'Highest one-second position rate in each period.' },
			],
			y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 0) + ' /s'; },
			stat: sline(m, f0, 'msg/s', [['positions peak', f0(stats(p).max)]]),
		};
	}

	function perAircraftChart(v) {
		var msgs = addnan(v.col('msg_local'), v.col('msg_remote'));
		var rate = zip([msgs, v.col('ac_total')], function (m, a) { return m == null || !a ? null : m / a; });
		return {
			lines: [{ label: 'Messages per aircraft', color: C(1), data: rate, grad: true, desc: 'Messages per second divided by aircraft tracked.' }],
			y: { min: 0 }, fmt: f1, tip: function (x) { return x.toFixed(1) + ' /s'; },
			stat: sline(rate, f1, 'msg/s per aircraft'),
		};
	}

	function tracksChart(v) {
		var all = map(v.col('tracks_all'), function (x) { return x * 3600; });
		var single = map(v.col('tracks_single'), function (x) { return x * 3600; });
		var multi = ema(sub(all, single), v.step, 480);
		single = ema(single, v.step, 480);
		var st = stack([multi, single]);
		var tot = addnan(multi, single), ts = stats(tot), sing = stats(single);
		return {
			lines: [
				{ label: 'One message only', color: C(2), data: st[1], raw: single, fill: 1, solid: true, desc: 'Tracks with a single message: usually noise or aircraft at the edge of range.' },
				{ label: 'Real tracks', color: C(1), data: st[0], raw: multi, fill: 1, solid: true, desc: 'Tracks with more than one message.' },
			],
			y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 0) + ' /h'; },
			stat: sline(tot, f0, 'per hour', [['one-message', ts.sum ? (100 * sing.sum / ts.sum).toFixed(0) + '%' : '-']]),
		};
	}

	function receiverCpuChart(v) {
		var pc = function (x) { return x / 10; };
		var reader = map(v.col('cpu_reader'), pc), bg = map(v.col('cpu_background'), pc),
			demod = map(v.col('cpu_demod'), pc), airspy = map(v.col('cpu_airspy'), pc);
		var st = stack([reader, bg, demod]);
		var lines = [
			{ label: 'Demodulator', color: C(7), data: st[2], raw: demod, fill: 1, solid: true, desc: 'Turning the raw radio signal into messages.' },
			{ label: 'Other', color: C(3), data: st[1], raw: bg, fill: 1, solid: true, desc: 'Network output, JSON files and other background work.' },
			{ label: 'USB', color: C(1), data: st[0], raw: reader, fill: 1, solid: true, desc: 'Reading samples from the SDR.' },
		];
		if (any(airspy)) lines.push({ label: 'Airspy', color: C(2), data: airspy, desc: 'CPU used by airspy_adsb.' });
		return {
			lines: lines, y: { min: 0, softMax: 5 },
			fmt: function (x) { return fmtNum(x, 0) + '%'; }, tip: function (x) { return x.toFixed(1) + '%'; },
			stat: sline(st[2], f1, '% of a core'),
		};
	}

	function dfChart(v) {
		var types = [[17, 'ADS-B'], [11, 'All-call replies, halved'], [4, 'Altitude replies'], [5, 'Squawk replies'], [20, 'Comm-B altitude'], [21, 'Comm-B squawk'], [0, 'Short air-air'], [16, 'Long air-air'], [18, 'TIS-B and non-transponder'], [19, 'Military']];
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
		var df17 = lines.length ? lines[0].data : null;
		return { lines: lines, y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 1) + ' /s'; }, stat: { items: [['DF17 avg', f1(stats(df17).avg)]], unit: '/s', now: f1(stats(df17).last) } };
	}

	function uatMessagesChart(v) {
		var m = v.col('msg');
		return {
			lines: [{ label: 'Messages', color: C(1), data: m, grad: true, desc: 'UAT messages decoded per second.' }],
			y: { min: 0 }, fmt: f1, tip: function (x) { return x.toFixed(1) + ' /s'; },
			stat: sline(m, f1, 'msg/s'),
		};
	}

	function airspySignal(m) {
		return function (v) {
			var med = v.col(m + '_median');
			return {
				lines: [
					{ label: 'Highest', color: C(1), data: v.col(m + '_max'), desc: 'Highest value in each period.' },
					{ label: 'Typical', color: N(), data: med, desc: 'Median value.' },
					{ label: 'Lowest', color: C(2), data: v.col(m + '_min'), desc: 'Lowest value in each period.' },
				],
				bands: [
					{ label: 'Middle 90%', color: C(1), hi: v.col(m + '_p95'), lo: v.col(m + '_p5'), a: 0.12, desc: '5th to 95th percentile.' },
					{ label: 'Middle 50%', color: C(3), hi: v.col(m + '_q3'), lo: v.col(m + '_q1'), a: 0.25, desc: '1st to 3rd quartile.' },
				],
				y: { min: 0, softMax: m === 'snr' ? 45 : 75 }, fmt: f0,
				tip: function (x) { return x.toFixed(1) + ' dB'; },
				stat: sline(med, f1, 'dB'),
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
				{ label: 'Lost buffers / min', color: C(2), data: lost, width: 2, desc: 'Sample buffers dropped because of CPU or USB overload. Should be 0.' },
			],
			y: { min: 0 }, fmt: f0, tip: f1,
			stat: { items: [['lost buffers', f0(stats(v.col('lost_buffers')).sum * v.step)], ['aircraft avg', f0(ac.avg)], ['aircraft peak', f0(ac.max)]], unit: '', now: null },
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
			['user', 'Programs', 1, 'Normal programs: decoder, feeders and so on.'],
			['nice', 'Low priority', 3, 'Low-priority programs, such as graph drawing.'],
			['system', 'System', 2, 'The operating system kernel.'],
			['wait', 'Disk wait', 8, 'Waiting for the disk or SD card. Constantly high values can mean a slow or worn SD card.'],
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
			lines: lines, y: { min: 0, max: 100 },
			fmt: function (x) { return fmtNum(x, 0) + '%'; }, tip: function (x) { return x.toFixed(1) + '%'; },
			stat: sline(usage, f1, '%'),
		};
	}

	function tempChart(v) {
		var u = tempUnit();
		var avg = tempConv(v.col('temp_cpu')), mx = tempConv(v.col('temp_cpu_max')), mn = tempConv(v.col('temp_cpu_min'));
		var lines = [{ label: 'CPU', color: C(2), data: avg, desc: 'Average CPU temperature.' }];
		var other = tempConv(v.col('temp_other'));
		if (any(other)) lines.push({ label: 'Other sensor', color: C(1), data: other, desc: 'Second temperature sensor.' });
		var st = sline(avg, f1, u);
		st.items[2] = ['hottest', f1(stats(mx).max)];
		st.items[3] = ['coolest', f1(stats(mn).min)];
		return {
			lines: lines,
			bands: [{ label: 'CPU low to high', color: C(2), hi: mx, lo: mn, a: 0.16, desc: 'Lowest and highest CPU temperature in each period.' }],
			y: { min: cfg().fahrenheit ? 32 : 0 }, fmt: function (x) { return fmtNum(x, 0) + '°'; }, tip: function (x) { return x.toFixed(1) + ' ' + u; },
			stat: st,
		};
	}

	function memoryChart(v) {
		var parts = [
			['used', 'Used by programs', 1, 'Memory programs are actively using.'],
			['buffers', 'Buffers', 3, 'Temporary storage for disk I/O; freed when needed.'],
			['cached', 'Cache', 4, 'Files kept in memory to speed things up; freed when needed. A full cache is normal.'],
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
			stat: {
				items: [['used avg', fmtBytes(used.avg)], ['used peak', fmtBytes(used.max)], ['total', fmtBytes(tot.last)]],
				unit: '', now: tot.last ? (100 * used.last / tot.last).toFixed(0) : null, nowUnit: '% used',
			},
		};
	}

	function diskUsageChart(v) {
		var used = addnan(v.col('df_used'), v.col('df_reserved')), free = v.col('df_free');
		var st = stack([used, free]);
		var su = stats(used), sf = stats(free);
		var pct = su.last != null && sf.last != null ? 100 * su.last / (su.last + sf.last) : null;
		return {
			lines: [
				{ label: 'Free', color: N(), a: 0.3, data: st[1], raw: free, fill: 1, solid: true, desc: 'Space still available.' },
				{ label: 'Used', color: C(1), data: st[0], raw: used, fill: 1, solid: true, desc: 'Space in use, including space reserved for the system.' },
			],
			y: { min: 0 }, bytes: true,
			fmt: function (x) { return fmtBytes(x, 0); }, tip: function (x) { return fmtBytes(x); },
			stat: {
				items: [['used', fmtBytes(su.last)], ['free', fmtBytes(sf.last)]], unit: '', now: pct == null ? null : pct.toFixed(0), nowUnit: '% full',
				status: pct >= 95 ? 'crit' : pct >= 85 ? 'warn' : null,
			},
		};
	}

	function mirror(labels, descs, a, b, fmt, tip, bytes) {
		var neg = map(b, function (x) { return -x; });
		var sa = stats(a), sb = stats(b);
		return {
			lines: [
				{ label: labels[0], color: C(1), data: a, fill: 0.25, desc: descs[0] },
				{ label: labels[1], color: C(2), data: neg, raw: b, fill: 0.25, desc: descs[1] },
			],
			y: { softMin: -1, softMax: 1, mirror: true }, bytes: !!bytes,
			fmt: function (x) { return fmt(Math.abs(x)); }, tip: tip,
			stat: { items: [[labels[0].toLowerCase() + ' avg', tip(sa.avg)], [labels[0].toLowerCase() + ' peak', tip(sa.max)], [labels[1].toLowerCase() + ' avg', tip(sb.avg)], [labels[1].toLowerCase() + ' peak', tip(sb.max)]], unit: '', now: null },
		};
	}
	function diskIopsChart(v) {
		return mirror(['Reads', 'Writes'], ['Read operations per second, above the line.', 'Write operations per second, below the line.'],
			v.col('disk_ops_read'), v.col('disk_ops_write'), f0, function (x) { return fmtNum(x, 1) + ' /s'; });
	}
	function diskBwChart(v) {
		return mirror(['Reads', 'Writes'], ['Data read per second, above the line.', 'Data written per second, below the line.'],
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
		return mirror(['Download', 'Upload'], ['Data received per second, above the line.', 'Data sent per second, below the line. Mostly feeding aggregator sites.'],
			rx, tx, function (x) { return fmtBytes(x, 0); }, function (x) { return fmtBytes(x) + '/s'; }, true);
	}

	// kpi: true = the current value is already on a stat tile, so the card does not repeat it
	var SECTIONS = [
		{
			id: 'traffic', group: 'adsb', title: 'Traffic', icon: 'activity', charts: [
				{
					id: 'messages', title: 'Messages received', icon: 'activity', wide: true, height: 250, kpi: true, build: messagesChart, need: ['msg_local'], overlay: true,
					src: ['msg_local', 'msg_remote', 'msg_pos', 'msg_strong'], calc: 'Messages = local accepted + remote accepted.',
					info: 'Messages your receiver decodes every second. The best single measure of how much your station hears.',
					note: 'A daily rhythm is normal. A drop that breaks the usual pattern points to the antenna, cable, SDR or decoder.',
				},
				{
					id: 'aircraft', title: 'Aircraft tracked', icon: 'plane', kpi: true, build: aircraftChart(false), need: ['ac_total'],
					src: ['ac_total', 'ac_total_max', 'ac_pos', 'ac_gps', 'ac_mlat', 'ac_tisb'], calc: 'No position = all aircraft - aircraft with a position.',
					info: 'Aircraft tracked at the same time, and how many of them have a known position.',
				},
				{
					id: 'tracks', title: 'New aircraft per hour', icon: 'route', build: tracksChart, need: ['tracks_all'],
					src: ['tracks_all', 'tracks_single'], calc: 'Real tracks = all tracks - one-message tracks, both x 3600, smoothed over 8 minutes.',
					info: 'A track starts each time an aircraft is heard for the first time. This counts how many start per hour.',
					note: 'A large share of one-message tracks usually means noise or interference.',
				},
				{
					id: 'per_ac', title: 'Messages per aircraft', icon: 'gauge', build: perAircraftChart, need: ['msg_local', 'ac_total'], all: true,
					src: ['msg_local', 'msg_remote', 'ac_total'], calc: 'Messages per second / aircraft tracked.',
					info: 'Messages per second from each aircraft on average. Shows reception quality independent of how busy the sky is.',
					note: 'Higher is better. Spikes when only a few aircraft are around are normal.',
				},
			],
		},
		{
			id: 'reception', group: 'adsb', title: 'Reception', icon: 'crosshair', charts: [
				{
					id: 'range', title: 'Distance to aircraft', icon: 'crosshair', kpi: true, build: rangeChart, need: ['range_max'],
					src: ['range_max', 'range_max_avg', 'range_median', 'range_min', 'range_q1', 'range_q3'],
					info: 'How far away received aircraft are, from the receiver location set in your decoder.',
					note: 'Limited by antenna height, obstacles and the horizon. Often lower at night because fewer high-flying aircraft are around.',
				},
				{
					id: 'signal', title: 'Signal strength', icon: 'signal', kpi: true, build: signalChart(false), need: ['sig_median', 'sig_signal'],
					src: ['sig_signal', 'sig_median', 'sig_peak', 'sig_min', 'sig_q1', 'sig_q3', 'sig_noise'], calc: 'Typical = median level, or the mean on decoders without a median.',
					info: 'How loud received messages are in dBFS, counting down from 0 (the loudest the SDR can measure).',
					note: 'If the loudest messages sit near 0 dBFS, try lowering the gain. A rising noise floor can mean new interference.',
				},
				{
					id: 'maxima', title: 'Peak rates', icon: 'trending', build: maximaChart, need: ['msg_local_max'],
					src: ['msg_local_max', 'msg_remote_max', 'msg_pos_max'],
					info: 'The busiest single second in each time slot, rather than the average.',
				},
				{
					id: 'gain', title: 'Receiver gain', icon: 'radio', build: gainChart, need: ['gain'], src: ['gain'],
					info: 'The gain the decoder reports. With automatic gain it changes over time.',
				},
			],
		},
		{
			id: 'decoder', group: 'adsb', title: 'Decoder', icon: 'cpu', charts: [
				{
					id: 'rcpu', title: 'Decoder CPU', icon: 'cpu', build: receiverCpuChart, need: ['cpu_demod'],
					src: ['cpu_reader', 'cpu_background', 'cpu_demod', 'cpu_airspy'], calc: 'Milliseconds of CPU per second / 10 = % of one core.',
					info: 'CPU time used by the decoder (readsb or dump1090), as a share of one core.',
					note: 'Close to 100% the decoder cannot keep up and messages are lost.',
				},
				{
					id: 'df', title: 'Message types', icon: 'layers', build: dfChart, need: ['df_17'],
					src: ['df_17', 'df_11', 'df_4', 'df_5', 'df_20', 'df_21', 'df_0', 'df_16', 'df_18', 'df_19'], calc: 'Per-minute counts / 60 (DF11 / 120).',
					info: 'Messages per second by downlink format. DF17 is ADS-B; most others are replies to radar.',
				},
			],
		},
		{
			id: 'uat', group: 'uat', title: 'UAT 978 MHz', icon: 'radio', charts: [
				{ id: 'uat_messages', title: 'UAT messages', icon: 'activity', build: uatMessagesChart, need: ['msg'], src: ['msg'], info: 'UAT messages decoded per second by dump978.' },
				{ id: 'uat_aircraft', title: 'UAT aircraft', icon: 'plane', build: aircraftChart(true), need: ['ac_total'], src: ['ac_total', 'ac_pos', 'ac_gps', 'ac_tisb'], info: 'UAT aircraft tracked at the same time, and how many have a position.' },
				{ id: 'uat_range', title: 'UAT distance', icon: 'crosshair', build: rangeChart, need: ['range_max'], src: ['range_max', 'range_max_avg', 'range_median', 'range_min', 'range_q1', 'range_q3'], info: 'How far away received UAT aircraft are.' },
				{ id: 'uat_signal', title: 'UAT signal', icon: 'signal', build: signalChart(true), need: ['sig_median'], src: ['sig_median', 'sig_peak', 'sig_min', 'sig_q1', 'sig_q3'], info: 'How loud received UAT messages are.' },
				{ id: 'uat_gain', title: 'UAT gain', icon: 'radio', build: gainChart, need: ['gain'], src: ['gain'], info: 'The UAT receiver gain.' },
			],
		},
		{
			id: 'airspy', group: 'airspy', title: 'Airspy', icon: 'waves', charts: [
				{ id: 'as_rssi', title: 'Airspy RSSI', icon: 'signal', build: airspySignal('rssi'), need: ['rssi_median'], src: ['rssi_min', 'rssi_p5', 'rssi_q1', 'rssi_median', 'rssi_q3', 'rssi_p95', 'rssi_max'], info: 'Received signal strength of decoded messages.' },
				{ id: 'as_snr', title: 'Airspy SNR', icon: 'signal', build: airspySignal('snr'), need: ['snr_median'], src: ['snr_min', 'snr_p5', 'snr_q1', 'snr_median', 'snr_q3', 'snr_p95', 'snr_max'], info: 'How far messages stand out above the noise. Higher is better.' },
				{ id: 'as_noise', title: 'Airspy noise', icon: 'waves', build: airspySignal('noise'), need: ['noise_median'], src: ['noise_min', 'noise_p5', 'noise_q1', 'noise_median', 'noise_q3', 'noise_p95', 'noise_max'], info: 'Background noise level. Lower is better.' },
				{ id: 'as_misc', title: 'Airspy settings', icon: 'radio', build: airspyMiscChart, need: ['samplerate'], src: ['gain', 'samplerate', 'preamble_filter', 'lost_buffers', 'aircraft_count'], info: 'Airspy settings, plus lost buffers (data dropped because the computer could not keep up).' },
			],
		},
		{
			id: 'system', group: 'system', title: 'System', icon: 'server', charts: [
				{
					id: 'cpu', title: 'CPU', icon: 'cpu', wide: true, build: systemCpuChart, need: ['cpu_idle'],
					src: ['cpu_user', 'cpu_nice', 'cpu_system', 'cpu_wait', 'cpu_interrupt', 'cpu_softirq', 'cpu_steal', 'cpu_idle'], calc: 'Each state / sum of all states including idle x 100.',
					info: 'How busy the processor is, averaged across all cores.',
				},
				{
					id: 'temp', title: 'Temperature', icon: 'thermometer', kpi: true, build: tempChart, need: ['temp_cpu'],
					src: ['temp_cpu', 'temp_cpu_max', 'temp_cpu_min', 'temp_other'], calc: 'Raw value / TEMP_MULTIPLIER.',
					info: 'CPU temperature.',
					note: 'A Raspberry Pi slows itself down from about 80 °C.',
				},
				{
					id: 'memory', title: 'Memory', icon: 'memory', build: memoryChart, need: ['mem_used'],
					src: ['mem_used', 'mem_buffers', 'mem_cached', 'mem_free'],
					info: 'How memory (RAM) is used.',
					note: 'Cache taking most of the memory is normal; it is given back when a program needs it.',
				},
				{
					id: 'network', title: 'Network', icon: 'network', build: networkChart, needRe: /^net_/,
					srcFn: function () { var o = []; netIfaces().forEach(function (i) { o.push('net_' + i + '_rx', 'net_' + i + '_tx'); }); return o; },
					calc: 'Sum of all interfaces except loopback.',
					info: 'Data sent and received over the network. Upload is drawn below the zero line.',
				},
				{
					id: 'disk_usage', title: 'Disk space', icon: 'drive', build: diskUsageChart, need: ['df_used'],
					src: ['df_used', 'df_reserved', 'df_free'], calc: 'Used = used + reserved.',
					info: 'How full the root file system is.',
					note: 'When it is full, logging, graphs and updates stop working.',
				},
				{
					id: 'disk_iops', title: 'Disk operations', icon: 'updown', build: diskIopsChart, need: ['disk_ops_read'],
					src: ['disk_ops_read', 'disk_ops_write'],
					info: 'Read and write operations per second. Writes are drawn below the zero line.',
					note: 'Constant heavy writing wears out SD cards.',
				},
				{
					id: 'disk_bw', title: 'Disk throughput', icon: 'updown', build: diskBwChart, need: ['disk_bytes_read'],
					src: ['disk_bytes_read', 'disk_bytes_write'],
					info: 'Data read from and written to disk per second. Writes are drawn below the zero line.',
				},
			],
		},
	];

	var SOURCE_NOTES = {
		msg_local: 'stats.json: local accepted',
		msg_remote: 'stats.json: remote accepted',
		msg_strong: 'stats.json: local strong_signals',
		msg_pos: 'stats.json: position_count_total',
		ac_total: 'aircraft.json: aircraft seen recently',
		ac_pos: 'aircraft.json: aircraft with a position',
		ac_gps: 'aircraft.json: ADS-B positions',
		ac_mlat: 'aircraft.json: MLAT positions',
		ac_tisb: 'aircraft.json: TIS-B positions',
		range_max: 'dump1090.py, from aircraft.json positions',
		sig_signal: 'stats.json: local signal',
		sig_noise: 'stats.json: local noise',
		sig_peak: 'stats.json: local peak_signal',
		tracks_all: 'stats.json: tracks all',
		tracks_single: 'stats.json: tracks single_message',
		cpu_demod: 'stats.json: cpu demod',
		cpu_reader: 'stats.json: cpu reader',
		cpu_background: 'stats.json: cpu background',
		gain: 'stats.json: gain_db',
		temp_cpu: 'system_stats.py: thermal zone',
		mem_used: 'system_stats.py: /proc/meminfo',
	};

	function chartAvailable(def, ids) {
		if (def.needRe) return ids.some(function (id) { return def.needRe.test(id); });
		var has = function (id) { return ids.indexOf(id) >= 0; };
		return def.all ? def.need.every(has) : def.need.some(has);
	}

	// ------------------------------------------------------------ stat tiles

	var TILES = [
		{
			id: 'aircraft', label: 'Aircraft', icon: 'plane', group: 'adsb', chart: 'aircraft',
			get: function (v) { return { a: v.col('ac_total'), peak: stats(v.col('ac_total_max')).max, f: f0, delta: 'pct' }; },
		},
		{
			id: 'messages', label: 'Messages', unit: '/s', icon: 'activity', group: 'adsb', chart: 'messages',
			get: function (v) { return { a: addnan(v.col('msg_local'), v.col('msg_remote')), f: f0, delta: 'pct' }; },
		},
		{
			id: 'positions', label: 'Positions', unit: '/s', icon: 'pin', group: 'adsb', chart: 'messages',
			get: function (v) { return { a: v.col('msg_pos'), f: f0, delta: 'pct' }; },
		},
		{
			id: 'range', label: 'Furthest aircraft', icon: 'crosshair', group: 'adsb', chart: 'range',
			get: function (v) {
				var u = rangeUnit();
				return { a: map(v.col('range_max'), function (x) { return x * u.k; }), unit: u.u, f: f0, delta: 'abs', peakLabel: 'record' };
			},
		},
		{
			id: 'signal', label: 'Signal', unit: 'dBFS', icon: 'signal', group: 'adsb', chart: 'signal',
			get: function (v) {
				var a = v.col('sig_median');
				if (!any(a)) a = v.col('sig_signal');
				return { a: a, f: function (x) { return x == null || !isFinite(x) ? '-' : x.toFixed(1); }, delta: 'abs', noPeak: true };
			},
		},
		{
			id: 'temp', label: 'CPU temperature', icon: 'thermometer', group: 'system', chart: 'temp',
			get: function (v) {
				var a = tempConv(v.col('temp_cpu')), last = stats(a).last, c = last == null ? null : tempC(last);
				return {
					a: a, unit: tempUnit(), f: f1, delta: 'abs', peakLabel: 'hottest', peak: stats(tempConv(v.col('temp_cpu_max'))).max,
					meter: c == null ? null : Math.max(0, Math.min(1, (c - 20) / 70)),
					status: c == null ? null : c >= 80 ? 'crit' : c >= 70 ? 'warn' : null,
				};
			},
		},
	];

	function sparkPath(a, w, h) {
		var n = a.length, buckets = Math.min(n, 100), pts = [], lo = Infinity, hi = -Infinity;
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
			var x = (i / Math.max(1, buckets - 1)) * w, y = h - 2 - ((v - lo) / (hi - lo)) * (h - 6);
			line += (line ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
			if (first == null) first = x;
			last = x;
		});
		return { line: line, area: line + 'L' + last.toFixed(1) + ' ' + h + 'L' + first.toFixed(1) + ' ' + h + 'Z' };
	}

	function renderTiles(views) {
		var html = '';
		TILES.forEach(function (k) {
			var v = views[k.group];
			if (!v || !state.charts[k.chart]) return;
			var r = k.get(v), s = stats(r.a);
			if (!s.n) return;
			var unit = r.unit || k.unit || '';
			var delta = '';
			if (s.last != null && s.avg != null && r.delta) {
				var d;
				if (r.delta === 'pct' && s.avg) {
					d = 100 * (s.last - s.avg) / Math.abs(s.avg);
					delta = Math.abs(d) < 2 ? 'at avg' : (d > 0 ? '+' : '-') + Math.abs(d).toFixed(0) + '% vs avg';
				} else if (r.delta === 'abs') {
					d = s.last - s.avg;
					delta = Math.abs(d) < 0.05 * Math.max(1, Math.abs(s.avg)) ? 'at avg' : (d > 0 ? '+' : '-') + r.f(Math.abs(d)) + ' vs avg';
				}
			}
			var cls = r.status ? ' ' + r.status : '';
			var pill = r.status ? '<span class="pill ' + r.status + '">' + (r.status === 'crit' ? 'Critical' : 'Warning') + '</span>' : '';
			var subtxt = 'avg ' + r.f(s.avg) + (r.noPeak ? '' : ' · ' + (r.peakLabel || 'peak') + ' ' + r.f(r.peak != null ? r.peak : s.max));
			var sp = sparkPath(r.a, 200, 28);
			html += '<button class="tile' + cls + '" data-chart="' + k.chart + '" title="Go to the chart">' +
				'<div class="tile-top"><span class="well">' + icon(k.icon) + '</span><span class="tile-label">' + esc(k.label) + '</span>' + pill + '</div>' +
				'<div class="tile-val"><b>' + esc(r.f(s.last)) + '</b><small>' + esc(unit) + '</small>' +
				(delta ? '<span class="delta">' + esc(delta) + '</span>' : '') + '</div>' +
				(r.meter != null ? '<div class="meter"><i style="width:' + (r.meter * 100).toFixed(0) + '%"></i></div>' : '') +
				'<div class="tile-sub">' + esc(subtxt) + '</div>' +
				'<div class="spark">' + (sp ? '<svg viewBox="0 0 200 28" preserveAspectRatio="none" aria-hidden="true">' +
					'<path d="' + sp.area + '" fill="var(--fg)" fill-opacity=".05"/><path d="' + sp.line + '" fill="none" stroke="var(--muted)" stroke-width="1.25" vector-effect="non-scaling-stroke"/></svg>' : '') +
				'</div></button>';
		});
		var box = $('tiles');
		box.innerHTML = html;
		each(box.querySelectorAll('.tile'), function (b) { b.onclick = function () { focusChart(b.dataset.chart); }; });
	}

	function focusChart(id) {
		var c = state.charts[id];
		if (!c) return;
		if (state.collapsed[c.def.section]) toggleSection(c.def.section);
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
			var head = el('div', 'sec-head', icon(sec.icon) + '<h2>' + esc(sec.title) + '</h2>');
			var btn = el('button', 'btn ghost sm', state.collapsed[sec.id] ? 'Show' : 'Hide');
			btn.setAttribute('aria-expanded', String(!state.collapsed[sec.id]));
			btn.onclick = function () { toggleSection(sec.id); };
			head.appendChild(btn);
			s.appendChild(head);
			var grid = el('div', 'grid');
			defs.forEach(function (def) {
				def.group = sec.group;
				def.section = sec.id;
				grid.appendChild(makeCard(def));
			});
			// an odd number of half-width cards leaves a hole: let the last one fill the row
			var half = defs.filter(function (d) { return !d.wide; });
			if (half.length % 2) state.charts[half[half.length - 1].id].card.classList.add('wide');
			s.appendChild(grid);
			root.appendChild(s);
			var a = el('a', null, icon(sec.icon) + esc(sec.title));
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
		var b = s.querySelector('.sec-head .btn');
		b.textContent = state.collapsed[id] ? 'Show' : 'Hide';
		b.setAttribute('aria-expanded', String(!state.collapsed[id]));
		if (!state.collapsed[id]) render();
	}

	function makeCard(def) {
		var card = el('div', 'card' + (def.wide ? ' wide' : ''));
		card.id = 'card-' + def.id;
		var head = el('div', 'card-head', icon(def.icon) + '<span class="card-title">' + esc(def.title) + '</span>');
		var ib = el('button', 'icon-btn ghost sm', icon('info'));
		ib.title = 'About this chart';
		ib.setAttribute('aria-label', 'About ' + def.title);
		ib.onclick = function () { openInfo(def); };
		head.appendChild(ib);
		var unitEl = el('span', 'card-unit');
		head.appendChild(unitEl);
		var nowEl = el('span', 'card-now');
		nowEl.hidden = true;
		head.appendChild(nowEl);
		var tools = el('div', 'card-tools');
		if (def.overlay) {
			var lab = el('label', 'toggle-lbl', '<span>Last week</span><span class="switch"><input type="checkbox"' + (settings.overlay ? ' checked' : '') + ' aria-label="Compare with the last 7 days"><span></span></span>');
			lab.title = 'Same time of day over the previous 7 days (ranges up to 48 hours)';
			lab.querySelector('input').onchange = function (e) {
				settings.overlay = e.target.checked;
				save('g1090ui-overlay', settings.overlay);
				render();
			};
			tools.appendChild(lab);
		}
		var csv = el('button', 'icon-btn ghost sm', icon('download'));
		csv.title = 'Download CSV';
		csv.setAttribute('aria-label', 'Download ' + def.title + ' as CSV');
		csv.onclick = function () { downloadCsv(def.id); };
		tools.appendChild(csv);
		var exp = el('button', 'icon-btn ghost sm', icon('maximize'));
		exp.title = 'Full screen';
		exp.setAttribute('aria-label', 'Show ' + def.title + ' full screen');
		exp.onclick = function () { toggleExpand(def.id); };
		tools.appendChild(exp);
		head.appendChild(tools);
		card.appendChild(head);
		var body = el('div', 'card-body');
		var chartEl = el('div', 'chart');
		body.appendChild(chartEl);
		var legend = el('div', 'legend');
		body.appendChild(legend);
		var statEl = el('div', 'statline');
		body.appendChild(statEl);
		card.appendChild(body);
		state.charts[def.id] = { def: def, card: card, el: chartEl, now: nowEl, unit: unitEl, legend: legend, stat: statEl, u: null, legendItems: [] };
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
		if (expanded && expanded.c === c) return Math.max(260, c.card.clientHeight - 150 - c.legend.offsetHeight);
		return c.def.height || 210;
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
		var pw = pop.offsetWidth;
		var x = align === 'right' ? r.right - pw : r.left + r.width / 2 - pw / 2;
		pop.style.left = Math.max(8, Math.min(x, window.innerWidth - pw - 8)) + 'px';
		pop.style.top = (r.bottom + 6) + 'px';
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
		else if (!$('drawer').hidden) closeInfo();
		else if (expanded) toggleExpand(expanded.c.def.id);
	});

	function openRange() {
		var pop = $('range-pop');
		if (openPopEl === pop) { closePop(); return; }
		var html = '<div class="range-cols">';
		PRESET_GROUPS.forEach(function (g) {
			html += '<div><h4>' + esc(g[0]) + '</h4>';
			g[1].forEach(function (p) {
				var secs = parseDuration(p[0]);
				var t = secs === 'all' ? tiersFinestFirst().slice(-1)[0] : tierFor(secs);
				var detail = t ? fmtStep(t.step) : '';
				html += '<button class="preset' + (state.preset === p[0] ? ' on' : '') + '" data-key="' + p[0] + '"><span>' + esc(p[1]) + '</span><span class="d">' + esc(detail) + '</span></button>';
			});
			html += '</div>';
		});
		html += '</div><form class="custom" id="custom-form"><h4>Custom range</h4>' +
			'<label class="field">From<input type="datetime-local" id="custom-from" required></label>' +
			'<label class="field">To<input type="datetime-local" id="custom-to" required></label>' +
			'<button class="btn primary" type="submit">Apply</button></form>';
		pop.innerHTML = html;
		each(pop.querySelectorAll('.preset'), function (b) {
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
		var on = pop.querySelector('.preset.on') || pop.querySelector('.preset');
		if (on) on.focus({ preventScroll: true });
	}

	function openSettings() {
		var pop = $('settings-pop');
		if (openPopEl === pop) { closePop(); return; }
		var classic = cfg().classic_url || '/graphs1090/';
		var segHtml = '<div class="seg" role="radiogroup" aria-label="Smoothing">' + [['off', 'Off'], ['light', 'Light'], ['strong', 'Strong']].map(function (o) {
			return '<button type="button" role="radio" data-val="' + o[0] + '" aria-checked="' + (settings.smooth === o[0]) + '">' + o[1] + '</button>';
		}).join('') + '</div>';
		pop.innerHTML =
			'<div class="set-row"><span class="lbl">Smoothing</span>' + segHtml + '</div>' +
			'<div class="set-row"><span class="lbl">Show all lines</span><label class="switch"><input type="checkbox" id="set-adv"' + (settings.showAdv ? ' checked' : '') + ' aria-label="Show all lines"><span></span></label></div>' +
			'<div class="set-row"><button class="btn ghost sm" id="set-reset">Reset hidden lines</button><a href="' + esc(classic) + '">Classic graphs</a></div>';
		each(pop.querySelectorAll('.seg button'), function (b) {
			b.onclick = function () {
				each(pop.querySelectorAll('.seg button'), function (c) { c.setAttribute('aria-checked', String(c === b)); });
				settings.smooth = b.dataset.val;
				save('g1090ui-smooth2', settings.smooth);
				render();
			};
		});
		$('set-adv').onchange = function (e) { settings.showAdv = e.target.checked; save('g1090ui-adv', settings.showAdv); render(); };
		$('set-reset').onclick = function () { state.vis = {}; save('g1090ui-vis', state.vis); render(); };
		openPop(pop, $('btn-settings'), 'right');
	}

	// ---- info side panel: always fully on screen, scrolls on its own

	var infoReturn = null;
	function openInfo(def) {
		var c = state.charts[def.id];
		infoReturn = document.activeElement;
		$('drawer-title').textContent = def.title;
		var html = '<p>' + esc(def.info || '') + '</p>';
		if (def.note) html += '<div class="note">' + esc(def.note) + '</div>';
		if (c && c.legendItems.length) {
			html += '<h4>Lines</h4><ul>';
			c.legendItems.forEach(function (it) {
				html += '<li><span class="sw" style="background:' + it.color + '"></span><span><span class="n">' + esc(it.label) + '</span>' +
					(it.desc ? '<br><span class="t">' + esc(it.desc) + '</span>' : '') + '</span></li>';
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
		$('drawer-body').innerHTML = html;
		$('drawer-body').scrollTop = 0;
		$('drawer-foot').textContent = (state.manifest.db || '') + ' · ' + fmtStep(state.step) + ' resolution · smoothing ' + settings.smooth;
		$('drawer').hidden = false;
		$('drawer-bd').hidden = false;
		$('drawer-close').focus({ preventScroll: true });
	}
	function closeInfo() {
		$('drawer').hidden = true;
		$('drawer-bd').hidden = true;
		if (infoReturn && infoReturn.focus) infoReturn.focus({ preventScroll: true });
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
					var html = '<div class="t">' + esc(fmtTime(u.data[0][idx], { year: state.to - state.from > 300 * DAY })) + '</div>';
					meta.rows.forEach(function (r) {
						if (!u.series[r.idx].show) return;
						var val;
						if (r.band) {
							var lo = r.lo[idx], hi = r.hi[idx];
							if (lo == null || hi == null) return;
							val = meta.tip(lo) + ' - ' + meta.tip(hi);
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
					var x = rect.left + u.cursor.left + 14, y = rect.top + u.cursor.top + 12;
					var tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
					if (x + tw > window.innerWidth - 8) x = rect.left + u.cursor.left - tw - 14;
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
			g.addColorStop(0, alpha(color, 0.22));
			g.addColorStop(1, alpha(color, 0.01));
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
		var grid = cssVar('--grid'), dim = cssVar('--dim');
		var fmt = spec.fmt || function (x) { return fmtNum(x); };
		var tip = spec.tip || fmt;
		var half = smoothHalf(view.x.length);
		var sm = function (a, skip) { return skip ? a : smoothArr(a, half); };
		var spline = half > 0 && uPlot.paths && uPlot.paths.spline ? uPlot.paths.spline() : null;

		// header: unit, and the current value unless a stat tile already shows it
		if (c.def.id === 'range' || c.def.id === 'uat_range') c.unit.textContent = rangeUnit().name;
		else if (c.def.id === 'temp') c.unit.textContent = tempUnit() === '°F' ? 'degrees Fahrenheit' : 'degrees Celsius';
		var st = spec.stat || { items: [] };
		if (!c.def.kpi && st.now != null && st.now !== '-') {
			c.now.innerHTML = esc(st.now) + '<small>' + esc(st.nowUnit || st.unit || '') + '</small>';
			c.now.hidden = false;
		} else c.now.hidden = true;
		c.card.classList.toggle('warn', st.status === 'warn');
		c.card.classList.toggle('crit', st.status === 'crit');

		// stat line under the chart
		c.stat.innerHTML = st.items.map(function (it) { return esc(it[0]) + ' <b>' + esc(it[1]) + '</b>'; }).join(' · ') +
			(st.unit ? ' <span>' + esc(st.unit) + '</span>' : '');
		c.stat.hidden = !st.items.length;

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
			if (l.solid) { s.fill = tint(l.color, l.a || 0.75); s.width = 1; s.stroke = tint(l.color, Math.min(1, (l.a || 0.75) + 0.2)); }
			else if (l.grad) s.fill = gradFill(l.color);
			else if (l.fill) s.fill = alpha(l.color, l.fill);
			if (spline && !l.nosmooth) s.paths = spline;
			series.push(s);
			var col = l.solid ? tint(l.color, l.a || 0.75) : l.color;
			rows.push({ idx: idx, raw: l.raw ? sm(l.raw, l.nosmooth) : null, label: l.label, color: col });
			legendItems.push({ label: l.label, idxs: [idx], color: col, desc: l.desc, show: show, dash: !!l.dash });
		});
		c.legendItems = legendItems;

		if (c.u) { c.u.destroy(); c.u = null; }
		c.el.innerHTML = '';
		c.legend.innerHTML = '';
		if (data.length < 2 || !view.x.length) {
			c.el.appendChild(el('div', 'empty', 'No samples in this range yet'));
			return;
		}

		var axisFont = '11px ' + cssVar('--mono');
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
				{ stroke: dim, grid: { show: false }, ticks: { show: false }, space: 90, font: axisFont, gap: 6 },
				{
					stroke: dim, grid: { stroke: grid, width: 1 }, ticks: { show: false }, size: 50, space: 48, gap: 6,
					font: axisFont,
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

		// legend only when there is more than one series
		if (legendItems.length > 1) legendItems.forEach(function (it) {
			var b = el('button', 'lg' + (it.show ? '' : ' off'));
			b.type = 'button';
			b.setAttribute('aria-pressed', String(it.show));
			b.innerHTML = '<span class="sw" style="background:' + (it.dash ? 'repeating-linear-gradient(90deg,' + it.color + ' 0 3px,transparent 3px 5px)' : it.color) + '"></span>' + esc(it.label);
			b.title = it.desc || it.label;
			b.onclick = function () {
				var show = b.classList.contains('off');
				var v = state.vis[c.def.id] = state.vis[c.def.id] || {};
				v[it.label] = show;
				save('g1090ui-vis', state.vis);
				it.show = show;
				b.classList.toggle('off', !show);
				b.setAttribute('aria-pressed', String(show));
				it.idxs.forEach(function (i) { c.u.setSeries(i, { show: show }); });
			};
			c.legend.appendChild(b);
		});
		c.legend.hidden = legendItems.length < 2;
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
	function goLive() {
		state.preset = state.preset || durationKey(state.to - state.from);
		state.history = [];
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
		var title = state.preset ? presetLabel(state.preset)
			: fmtTime(state.from, { year: yr, dateOnly: dateOnly }) + ' - ' + fmtTime(state.to, { year: yr, dateOnly: dateOnly });
		$('range-title').textContent = title;
		$('range-res').textContent = fmtStep(state.step);
		$('btn-range').title = fmtTime(state.from, { year: true }) + ' - ' + fmtTime(state.to, { year: true }) + ' · ' + fmtStep(state.step) + ' resolution';
		$('btn-next').disabled = !!state.preset;
	}

	// ---- live status: Live / Stale / Offline / Paused, with time since the last new data

	function lastUpdate() {
		var u = 0;
		((state.manifest && state.manifest.tiers) || []).forEach(function (t) { if (t.updated > u) u = t.updated; });
		return u;
	}
	function updateStatus() {
		var box = $('status'), word, cls, age = '';
		var u = lastUpdate();
		if (document.hidden) { word = 'Paused'; cls = ''; }
		else if (state.offline) { word = 'Offline'; cls = 'offline'; }
		else if (!u) { word = 'No data'; cls = ''; }
		else {
			var a = now() - u;
			age = fmtAge(a);
			if (a < STALE_AFTER) { word = 'Live'; cls = 'live'; } else { word = 'Stale'; cls = 'stale'; }
		}
		if (!state.preset && cls === 'live') { word = 'History'; cls = ''; age = ''; }
		box.className = 'status' + (cls ? ' ' + cls : '');
		box.querySelector('.dot').className = 'dot' + (cls ? '' : ' ring');
		$('status-word').textContent = word;
		$('status-age').textContent = age;
		box.title = (u ? 'Last data export ' + fmtTime(u, { year: true }) + '. ' : '') + (state.preset ? '' : 'Click to follow the latest data.');
	}

	function updateFooter() {
		var m = state.manifest, classic = cfg().classic_url || '/graphs1090/';
		var u = lastUpdate();
		var parts = [
			'graphs1090-ui ' + esc(m.version || ''),
			esc(m.db || ''),
			u ? 'updated ' + esc(fmtClock(u)) : 'not updated yet',
			esc(fmtStep(state.step)) + ' resolution',
			'<a href="' + esc(classic) + '">classic graphs</a>',
		];
		$('foot').innerHTML = parts.map(function (p) { return '<span>' + p + '</span>'; }).join('');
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
		var tier = tierFor(now() - state.from);
		if (!tier) return;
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
			$('loading').hidden = true;
			updateRangeUi();
			updateStatus();
			updateFooter();
			renderTiles(views);
			var ctx = { d8: d8, overlayOn: wantOverlay, hasAirspy: !!(views.adsb && views.adsb.has('cpu_airspy')) };
			Object.keys(state.charts).forEach(function (id) {
				var c = state.charts[id];
				if (state.collapsed[c.def.section]) return;
				var v = views[c.def.group];
				if (!v) return;
				try { drawChart(c, v, ctx); }
				catch (e) {
					console.error('chart ' + id, e);
					c.el.innerHTML = '<div class="empty">This chart could not be drawn</div>';
				}
			});
			showBanner(null);
		}).catch(function (e) {
			console.error(e);
			showBanner('Could not load graph data.', esc(e.message));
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

	function showBanner(title, detail) {
		var b = $('banner');
		b.hidden = !title;
		if (title) b.innerHTML = icon('alert') + '<div><b>' + esc(title) + '</b>' + (detail ? ' ' + detail : '') + '</div>';
	}

	// ------------------------------------------------------------ controls

	function toLocalInput(t) {
		var d = new Date(t * 1000), pad = function (n) { return (n < 10 ? '0' : '') + n; };
		return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
	}

	function isLight() { return document.documentElement.getAttribute('data-theme') === 'light'; }
	function updateThemeIcon() {
		$('theme-icon').innerHTML = isLight() ? ICONS.moon : ICONS.sun;
		$('btn-theme').title = isLight() ? 'Dark theme' : 'Light theme';
	}

	function bindControls() {
		$('btn-prev').onclick = function () { shift(-1); };
		$('btn-next').onclick = function () { shift(1); };
		$('status').onclick = goLive;
		$('btn-range').onclick = function (e) { e.stopPropagation(); openRange(); };
		$('btn-settings').onclick = function (e) { e.stopPropagation(); openSettings(); };
		$('btn-theme').onclick = function () {
			var light = !isLight();
			if (light) document.documentElement.setAttribute('data-theme', 'light');
			else document.documentElement.removeAttribute('data-theme');
			try { localStorage.setItem('g1090ui-theme', light ? 'light' : 'dark'); } catch (e) {}
			updateThemeIcon();
			if (state.manifest) render();
		};
		$('drawer-close').onclick = closeInfo;
		$('drawer-bd').onclick = closeInfo;
		updateThemeIcon();
		var rt;
		window.addEventListener('resize', function () {
			clearTimeout(rt);
			rt = setTimeout(function () { Object.keys(state.charts).forEach(function (id) { resizeChart(state.charts[id]); }); }, 100);
		});
		document.addEventListener('visibilitychange', function () {
			updateStatus();
			if (!document.hidden) poll();
		});
	}

	function poll() {
		if (document.hidden || !state.manifest) return;
		getJSON('manifest.json').then(function (m) {
			var wasOffline = state.offline;
			state.offline = false;
			state.manifest = m;
			if (state.preset || wasOffline) refresh(); else updateStatus();
		}).catch(function () {
			state.offline = true;
			updateStatus();
		});
	}

	function init() {
		getJSON('manifest.json').then(function (m) {
			state.offline = false;
			state.manifest = m;
			var c = cfg();
			if (c.title) document.title = c.title;
			if (c.header) $('page-header').textContent = c.header;
			if (!tiersFinestFirst().length) {
				updateStatus();
				$('loading').hidden = true;
				if (Object.keys(m.groups || {}).length) showBanner('No samples yet.', 'The first export finishes within a minute.');
				else showBanner('No graphs1090 data found.', 'Looked in <code>' + esc(m.db || '') + '</code>. Set <code>RRD_DIR</code> in <code>/etc/default/graphs1090-ui</code> if graphs1090 runs in Docker.');
				state.manifest = null;
				setTimeout(init, 20000);
				return;
			}
			buildLayout();
			refresh();
		}).catch(function () {
			state.offline = true;
			updateStatus();
			$('loading').hidden = true;
			showBanner('Offline.', 'Could not reach the graphs1090-ui service. Retrying...');
			setTimeout(init, 10000);
		});
	}

	bindControls();
	readUrl();
	init();
	setInterval(poll, 30000);
	setInterval(function () { if (!document.hidden) updateStatus(); }, 1000);
})();
