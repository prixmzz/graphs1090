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
	var STALE_AFTER = 180; // the 1-minute data is exported every 30 seconds

	var PRESET_GROUPS = [
		['Recent', [['1h', 'Last hour'], ['3h', 'Last 3 hours'], ['6h', 'Last 6 hours'], ['12h', 'Last 12 hours'], ['24h', 'Last 24 hours'], ['48h', 'Last 48 hours']]],
		['Days', [['7d', 'Last 7 days'], ['14d', 'Last 14 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days']]],
		['Long term', [['6mo', 'Last 6 months'], ['1y', 'Last year'], ['2y', 'Last 2 years'], ['3y', 'Last 3 years'], ['5y', 'Last 5 years'], ['all', 'All time']]],
	];
	var LEGACY = { '180d': '6mo', '365d': '1y', '730d': '2y', '1095d': '3y', '1825d': '5y', '3650d': '10y' };

	var settings = {
		smooth: load('g1090ui-smooth2', 'off'),
		showAdv: load('g1090ui-adv', false),
	};

	var state = {
		preset: '24h',
		from: 0, to: 0,
		history: [],
		manifest: null,
		cache: {},
		charts: {},
		vis: load('g1090ui-vis', {}),
		collapsed: {},
		step: 60,
		offline: false,
		tab: 'overview',
		stats: null,
		acnow: null,
		lastViews: null,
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
		tag: '<path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.41l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5"/>',
		trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
		repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
		sparkles: '<path d="M9.94 14.06 4 20M12 2l1.8 4.6L18.4 8.4l-4.6 1.8L12 14.8l-1.8-4.6L5.6 8.4l4.6-1.8z"/><path d="M20 14v4M22 16h-4"/>',
		shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
		mountain: '<path d="m8 3 4 8 5-5 5 15H2L8 3z"/>',
		zap: '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>',
		calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
		clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
		compass: '<circle cx="12" cy="12" r="10"/><path d="m16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36z"/>',
		list: '<path d="M3 12h.01M3 18h.01M3 6h.01M8 12h13M8 18h13M8 6h13"/>',
		grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
		building: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M16 6h.01M12 6h.01M12 10h.01M12 14h.01M16 10h.01M16 14h.01M8 10h.01M8 14h.01"/>',
		external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
		heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
		check: '<path d="M20 6 9 17l-5-5"/>',
		arrow: '<path d="M5 12h14M12 5l7 7-7 7"/>',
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
	function any(a) { return !!a && a.some(function (v) { return v != null; }); }

	// stat line under a chart: average, highest, lowest
	function sline(a, f, unit, extra) {
		var s = stats(a);
		return {
			items: [['Average', f(s.avg)], ['Highest', f(s.max)], ['Lowest', f(s.min)]].concat(extra || []),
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

	// One chart per fact, named for exactly what it shows.

	function aircraftChart(v) {
		var total = v.col('ac_total'), pos = v.col('ac_pos');
		var st = sline(total, f0, 'aircraft'), peak = stats(v.col('ac_total_max')).max;
		if (peak != null) st.items[1] = ['Highest', f0(peak)];
		return {
			lines: [
				{ label: 'Total aircraft', color: C(1), data: total, grad: true, desc: 'All aircraft your station can hear at that moment.' },
				{ label: 'Shown on map', color: C(3), data: pos, desc: 'Aircraft with a known position.' },
			],
			y: { min: 0 }, fmt: f0, tip: f0, stat: st,
		};
	}

	function messagesChart(v) {
		var msgs = v.has('msg') ? v.col('msg') : addnan(v.col('msg_local'), v.col('msg_remote'));
		return {
			lines: [{ label: 'Messages', color: C(1), data: msgs, grad: true, desc: 'Messages received from aircraft each second.' }],
			y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 0) + ' per second'; }, stat: sline(msgs, f0, 'per second'),
		};
	}

	function rangeChart(v) {
		var u = rangeUnit(), far = map(v.col('range_max'), function (x) { return x * u.k; });
		return {
			lines: [{ label: 'Furthest aircraft', color: C(1), data: far, grad: true, desc: 'Distance to the furthest aircraft received.' }],
			y: { min: 0 }, fmt: f0, tip: function (x) { return fmtNum(x, 0) + ' ' + u.u; }, stat: sline(far, f0, u.u),
		};
	}

	function signalChart(v) {
		var avg = zip([v.col('sig_median'), v.col('sig_signal')], function (m, s) { return m != null ? m : s; });
		var fd = function (x) { return x == null || !isFinite(x) ? '-' : x.toFixed(1); };
		return {
			lines: [
				{ label: 'Strongest', color: C(2), data: v.col('sig_peak'), desc: 'The strongest message.' },
				{ label: 'Typical', color: C(1), data: avg, width: 2, desc: 'A typical message.' },
				{ label: 'Weakest', color: C(3), data: v.col('sig_min'), desc: 'The weakest message still received.' },
			],
			y: { softMax: 0, softMin: -40 }, fmt: f0, tip: function (x) { return x.toFixed(1) + ' dBFS'; }, stat: sline(avg, fd, 'dBFS'),
		};
	}

	function gainChart(v) {
		var g = v.col('gain');
		return {
			lines: [{ label: 'Gain', color: C(1), data: g, width: 2, desc: 'How much the receiver amplifies the signal.', nosmooth: true }],
			y: { min: 0 }, fmt: f0, tip: function (x) { return x.toFixed(1) + ' dB'; }, stat: sline(g, f1, 'dB'),
		};
	}

	function snrChart(v) {
		var a = v.col('snr_median');
		return {
			lines: [{ label: 'Signal above noise', color: C(1), data: a, grad: true, desc: 'How far messages stand out from background noise.' }],
			y: { min: 0 }, fmt: f0, tip: function (x) { return x.toFixed(1) + ' dB'; }, stat: sline(a, f1, 'dB'),
		};
	}

	function pctChart(label, desc, a, max) {
		return {
			lines: [{ label: label, color: C(1), data: a, grad: true, desc: desc }],
			y: max ? { min: 0, max: max } : { min: 0 }, fmt: function (x) { return fmtNum(x, 0) + '%'; },
			tip: function (x) { return x.toFixed(1) + '%'; }, stat: sline(a, f1, '%'),
		};
	}

	function decoderCpuChart(v) {
		var a = map(addnan(v.col('cpu_demod'), v.col('cpu_reader'), v.col('cpu_background')), function (x) { return x / 10; });
		return pctChart('Decoder CPU', 'Processor time used by readsb or dump1090.', a);
	}

	function cpuChart(v) {
		var names = ['idle', 'interrupt', 'nice', 'softirq', 'steal', 'system', 'user', 'wait'];
		var total = addnan.apply(null, names.map(function (n) { return v.col('cpu_' + n); }));
		var a = zip([v.col('cpu_idle'), total], function (i, t) { return i == null || !t ? null : 100 * (1 - i / t); });
		return pctChart('CPU', 'How busy the processor is.', a, 100);
	}

	function memoryChart(v) {
		var total = addnan(v.col('mem_used'), v.col('mem_buffers'), v.col('mem_cached'), v.col('mem_free'));
		return pctChart('Memory', 'Memory used by programs.', zip([v.col('mem_used'), total], function (u, t) { return u == null || !t ? null : 100 * u / t; }), 100);
	}

	function diskUsageChart(v) {
		var used = addnan(v.col('df_used'), v.col('df_reserved'));
		var a = zip([used, v.col('df_free')], function (u, f) { return u == null || f == null ? null : 100 * u / (u + f); });
		var c = pctChart('Disk space', 'How full the disk is.', a, 100), last = stats(a).last;
		c.stat.status = last >= 95 ? 'crit' : last >= 85 ? 'warn' : null;
		return c;
	}

	function tempChart(v) {
		var u = tempUnit(), a = tempConv(v.col('temp_cpu'));
		return {
			lines: [{ label: 'Temperature', color: C(1), data: a, grad: true, desc: 'Processor temperature.' }],
			y: { min: cfg().fahrenheit ? 32 : 0 }, fmt: function (x) { return fmtNum(x, 0) + '°'; },
			tip: function (x) { return x.toFixed(1) + ' ' + u; }, stat: sline(a, f1, u),
		};
	}

	function inOutChart(inLabel, outLabel, a, b) {
		var r = function (x) { return fmtBytes(x) + '/s'; };
		return {
			lines: [
				{ label: inLabel, color: C(1), data: a, grad: true, desc: inLabel + ' per second.' },
				{ label: outLabel, color: C(2), data: b, desc: outLabel + ' per second.' },
			],
			y: { min: 0 }, bytes: true, fmt: function (x) { return fmtBytes(x, 0); }, tip: r,
			stat: { items: [['Average ' + inLabel.toLowerCase(), r(stats(a).avg)], ['Average ' + outLabel.toLowerCase(), r(stats(b).avg)]], unit: '', now: null },
		};
	}
	function netIfaces() {
		return ((state.manifest.groups.system) || []).filter(function (id) { return /^net_.*_rx$/.test(id); })
			.map(function (id) { return id.slice(4, -3); });
	}
	function networkChart(v) {
		var ifs = netIfaces();
		return inOutChart('Download', 'Upload',
			addnan.apply(null, ifs.map(function (i) { return v.col('net_' + i + '_rx'); })),
			addnan.apply(null, ifs.map(function (i) { return v.col('net_' + i + '_tx'); })));
	}
	function diskChart(v) { return inOutChart('Read', 'Write', v.col('disk_bytes_read'), v.col('disk_bytes_write')); }

	// info panels: what it shows, normal, worry (when to look closer)
	var SECTIONS = [
		{
			id: 'graphs', group: 'adsb', title: 'Graphs', icon: 'activity', tab: 'graphs', charts: [
				{ id: 'aircraft', title: 'Aircraft seen at once', icon: 'plane', build: aircraftChart, need: ['ac_total'], src: ['ac_total', 'ac_total_max', 'ac_pos'],
					what: 'How many aircraft your station could hear at each moment.', normal: 'More during the day, fewer at night.',
					worry: 'A sudden drop in the middle of the day can mean an antenna, cable or receiver problem.' },
				{ id: 'messages', title: 'Messages per second', icon: 'activity', build: messagesChart, need: ['msg_local', 'msg_remote'], src: ['msg_local', 'msg_remote'],
					what: 'Aircraft constantly send short radio messages. This is how many you receive every second.', normal: 'It rises and falls with the number of aircraft.',
					worry: 'Zero means nothing is being received.' },
				{ id: 'range', title: 'Furthest aircraft', icon: 'crosshair', build: rangeChart, need: ['range_max'], src: ['range_max'],
					what: 'The distance to the furthest aircraft you received.', normal: 'It depends on your antenna, its height and what blocks its view.',
					worry: 'If it stays much lower than usual, check the antenna and cable.' },
				{ id: 'signal', title: 'Signal strength', icon: 'signal', build: signalChart, need: ['sig_median', 'sig_signal'], src: ['sig_signal', 'sig_median', 'sig_peak', 'sig_min'],
					what: 'How strong the received messages are. The scale ends at 0, so -10 is stronger than -30.', normal: 'Nearby aircraft are strong, distant ones are weak.',
					worry: 'If the strongest line sits at 0 all the time, try a lower gain.' },
				{ id: 'gain', title: 'Receiver gain', icon: 'radio', build: gainChart, need: ['gain'], src: ['gain'],
					what: 'How much your receiver amplifies the signal.', normal: 'Flat, or small steps if gain is automatic.' },
				{ id: 'uat_aircraft', g: 'uat', title: 'UAT aircraft seen at once', icon: 'plane', build: aircraftChart, need: ['ac_total'], src: ['ac_total', 'ac_pos'],
					what: 'Aircraft heard on 978 MHz, a second frequency used in the USA.' },
				{ id: 'uat_messages', g: 'uat', title: 'UAT messages per second', icon: 'activity', build: messagesChart, need: ['msg'], src: ['msg'],
					what: 'Messages received per second on 978 MHz.' },
				{ id: 'uat_range', g: 'uat', title: 'UAT furthest aircraft', icon: 'crosshair', build: rangeChart, need: ['range_max'], src: ['range_max'],
					what: 'Distance to the furthest aircraft received on 978 MHz.' },
				{ id: 'as_snr', g: 'airspy', title: 'Airspy signal quality', icon: 'signal', build: snrChart, need: ['snr_median'], src: ['snr_median'],
					what: 'How far messages stand out from background noise. Higher is better.' },
			],
		},
		{
			id: 'system', group: 'system', title: 'System', icon: 'server', tab: 'system', charts: [
				{ id: 'cpu', title: 'CPU usage', icon: 'cpu', build: cpuChart, need: ['cpu_idle'], src: ['cpu_idle', 'cpu_user', 'cpu_system', 'cpu_wait'], what: 'How busy the whole computer is.', worry: 'Close to 100% for a long time.' },
				{ id: 'rcpu', g: 'adsb', title: 'Decoder CPU usage', icon: 'cpu', build: decoderCpuChart, need: ['cpu_demod', 'cpu_background'], src: ['cpu_demod', 'cpu_reader', 'cpu_background'], what: 'How much of one processor core the aircraft decoder uses.', worry: 'Close to 100%: messages can be lost.' },
				{ id: 'temp', title: 'Temperature', icon: 'thermometer', build: tempChart, need: ['temp_cpu'], src: ['temp_cpu'], what: 'How hot the processor is.', worry: 'Above about 80 °C.' },
				{ id: 'memory', title: 'Memory usage', icon: 'memory', build: memoryChart, need: ['mem_used'], src: ['mem_used', 'mem_buffers', 'mem_cached', 'mem_free'], what: 'How much memory programs are using.', worry: 'Above about 90%.' },
				{ id: 'disk_usage', title: 'Disk space used', icon: 'drive', build: diskUsageChart, need: ['df_used'], src: ['df_used', 'df_reserved', 'df_free'], what: 'How full the disk is.', worry: 'Above about 85%.' },
				{ id: 'disk_bw', title: 'Disk read and write', icon: 'updown', build: diskChart, need: ['disk_bytes_read'], src: ['disk_bytes_read', 'disk_bytes_write'], what: 'How much data is read from and written to the disk.' },
				{ id: 'network', title: 'Network download and upload', icon: 'network', build: networkChart, needRe: /^net_/,
					srcFn: function () { var o = []; netIfaces().forEach(function (i) { o.push('net_' + i + '_rx', 'net_' + i + '_tx'); }); return o; },
					what: 'How much data the computer receives and sends.' },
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
		{ label: 'Aircraft', icon: 'plane', chart: 'aircraft', get: function (v) { return { a: v.col('ac_total'), high: stats(v.col('ac_total_max')).max, unit: '' }; } },
		{ label: 'Messages per second', icon: 'activity', chart: 'messages', get: function (v) { return { a: addnan(v.col('msg_local'), v.col('msg_remote')), unit: '' }; } },
		{ label: 'Furthest aircraft', icon: 'crosshair', chart: 'range', get: function (v) { var u = rangeUnit(); return { a: map(v.col('range_max'), function (x) { return x * u.k; }), unit: u.u }; } },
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
		var html = '', v = views && views.adsb, live = !!state.preset;
		var tile = function (ico, label, val, unit, sub, attr, spark) {
			return '<button class="tile" ' + attr + '><div class="tile-top"><span class="well">' + icon(ico) + '</span><span class="tile-label">' + esc(label) + '</span></div>' +
				'<div class="tile-val"><b>' + esc(val) + '</b><small>' + esc(unit) + '</small></div><div class="tile-sub">' + esc(sub) + '</div><div class="spark">' + spark + '</div></button>';
		};
		if (v) TILES.forEach(function (k) {
			if (!state.charts[k.chart]) return;
			var r = k.get(v), s = stats(r.a);
			if (!s.n) return;
			var sp = sparkPath(r.a, 200, 28);
			// a live range shows the latest value, a past range its average
			html += tile(k.icon, k.label + (live ? ' now' : ', average'), f0(live ? s.last : s.avg), r.unit,
				(live ? 'Average ' + f0(s.avg) + ' · ' : '') + 'Highest ' + f0(r.high != null ? r.high : s.max), 'data-chart="' + k.chart + '"',
				sp ? '<svg viewBox="0 0 200 28" preserveAspectRatio="none" aria-hidden="true"><path d="' + sp.area + '" fill="var(--fg)" fill-opacity=".05"/><path d="' + sp.line + '" fill="none" stroke="var(--muted)" stroke-width="1.25" vector-effect="non-scaling-stroke"/></svg>' : '');
		});
		if (state.stats) html += tile('plane', 'Total aircraft', fmtCount(state.stats.unique), '', fmtCount(state.stats.new) + ' new · ' + rangeName(), 'data-tab="aircraft"', '');
		var box = $('tiles');
		box.innerHTML = html;
		each(box.querySelectorAll('.tile'), function (b) {
			b.onclick = function () { if (b.dataset.tab) setTab(b.dataset.tab); else focusChart(b.dataset.chart); };
		});
	}

	function focusChart(id) {
		var c = state.charts[id];
		if (!c) return;
		if (c.def.tab !== state.tab) setTab(c.def.tab);
		if (state.collapsed[c.def.section]) toggleSection(c.def.section);
		c.card.scrollIntoView({ behavior: 'smooth', block: 'center' });
		c.card.classList.remove('flash');
		void c.card.offsetWidth;
		c.card.classList.add('flash');
	}

	// ------------------------------------------------------------ layout

	function d_group(def, sec) { return def.g || sec.group; }

	function buildLayout() {
		var toc = $('toc');
		['graphs', 'system'].forEach(function (t) { $(t + '-sections').innerHTML = ''; });
		toc.innerHTML = '';
		state.charts = {};
		var groups = state.manifest.groups || {};
		SECTIONS.forEach(function (sec) {
			var ids = groups[sec.group];
			if (!ids) return;
			var defs = sec.charts.filter(function (d) { var gi = groups[d.g || sec.group]; return gi && chartAvailable(d, gi); });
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
				def.group = d_group(def, sec);
				def.section = sec.id;
				def.tab = sec.tab;
				grid.appendChild(makeCard(def));
			});
			// an odd number of half-width cards leaves a hole: let the last one fill the row
			var half = defs.filter(function (d) { return !d.wide; });
			if (half.length % 2) state.charts[half[half.length - 1].id].card.classList.add('wide');
			s.appendChild(grid);
			$(sec.tab + '-sections').appendChild(s);
			return;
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
		var unitEl = el('span', 'card-unit', def.unitText ? esc(def.unitText) : '');
		head.appendChild(unitEl);
		var nowEl = el('span', 'card-now');
		nowEl.hidden = true;
		head.appendChild(nowEl);
		var tools = el('div', 'card-tools');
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
		// keep the graph exactly as wide as its card, whatever changed the width
		if (window.ResizeObserver) {
			var rc = state.charts[def.id];
			new ResizeObserver(function () {
				if (rc.u && rc.el.clientWidth && rc.u.width !== rc.el.clientWidth) requestAnimationFrame(function () { resizeChart(rc); });
			}).observe(chartEl);
		}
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
		return c.def.height || 230;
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
		if (openPopEl && openPopEl.id === 'range-pop' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
			var items = Array.prototype.slice.call(openPopEl.querySelectorAll('.menu-item'));
			var i = items.indexOf(document.activeElement);
			items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
			e.preventDefault();
			return;
		}
		if (e.key !== 'Escape') return;
		if (openPopEl) closePop();
		else if (!$('drawer').hidden) closeInfo();
		else if (expanded) toggleExpand(expanded.c.def.id);
	});

	var RANGE_OPTIONS = [
		['1h', 'Last hour'], ['2h', 'Last 2 hours'], ['6h', 'Last 6 hours'], ['12h', 'Last 12 hours'],
		['24h', 'Last 24 hours'], ['48h', 'Last 48 hours'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'],
		['1y', 'Last year'], ['all', 'All time'],
	];
	var CHECK = '<svg class="i chk" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';

	function openRange(showCustom) {
		var pop = $('range-pop');
		if (openPopEl === pop && !showCustom) { closePop(); return; }
		var isCustom = !state.preset || !RANGE_OPTIONS.some(function (o) { return o[0] === state.preset; });
		var html = RANGE_OPTIONS.map(function (o) {
			var on = state.preset === o[0];
			return '<button class="menu-item" role="menuitemradio" aria-checked="' + on + '" data-key="' + o[0] + '">' +
				esc(o[1]) + CHECK + '</button>';
		}).join('');
		html += '<div class="menu-sep"></div><button class="menu-item" role="menuitemradio" aria-checked="' + isCustom + '" id="range-custom-btn">' +
			'Custom range' + CHECK + '</button>' +
			'<form class="menu-custom" id="custom-form"' + (showCustom || isCustom ? '' : ' hidden') + '>' +
			'<label class="field">From<input type="datetime-local" id="custom-from" required></label>' +
			'<label class="field">To<input type="datetime-local" id="custom-to" required></label>' +
			'<button class="btn primary" type="submit">Show</button></form>';
		pop.innerHTML = html;
		each(pop.querySelectorAll('.menu-item[data-key]'), function (b) {
			b.onclick = function () { closePop(); setPreset(b.dataset.key); };
		});
		$('custom-from').value = toLocalInput(state.from);
		$('custom-to').value = toLocalInput(state.to);
		$('range-custom-btn').onclick = function () {
			var f = $('custom-form');
			f.hidden = !f.hidden;
			if (!f.hidden) $('custom-from').focus({ preventScroll: true });
		};
		$('custom-form').onsubmit = function (e) {
			e.preventDefault();
			var f = Math.floor(new Date($('custom-from').value).getTime() / 1000);
			var t = Math.floor(new Date($('custom-to').value).getTime() / 1000);
			if (!(t > f)) return;
			closePop();
			commitRange(f, t);
		};
		if (openPopEl !== pop) openPop(pop, $('btn-range'), 'right');
		var cur = pop.querySelector('.menu-item[aria-checked="true"]') || pop.querySelector('.menu-item');
		if (cur) cur.focus({ preventScroll: true });
	}

	function openSettings() {
		var pop = $('settings-pop');
		if (openPopEl === pop) { closePop(); return; }
		var classic = cfg().classic_url || '/graphs1090/';
		function seg(name, label, opts, cur) {
			return '<div class="set-row"><span class="lbl">' + label + '</span><div class="seg" role="radiogroup" aria-label="' + label + '" data-name="' + name + '">' +
				opts.map(function (o) {
					return '<button type="button" role="radio" data-val="' + o[0] + '" aria-checked="' + (cur === o[0]) + '">' + o[1] + '</button>';
				}).join('') + '</div></div>';
		}
		pop.innerHTML =
			seg('smooth', 'Smoothing', [['off', 'Off'], ['light', 'Light'], ['strong', 'Strong']], settings.smooth) +
						'<div class="set-row"><span class="lbl">Show all lines</span><label class="switch"><input type="checkbox" id="set-adv"' + (settings.showAdv ? ' checked' : '') + ' aria-label="Show all lines"><span></span></label></div>' +
			'<div class="set-row"><button class="btn ghost sm" id="set-reset">Reset hidden lines</button><a href="' + esc(classic) + '">Classic graphs</a></div>';
		each(pop.querySelectorAll('.seg'), function (g) {
			each(g.querySelectorAll('button'), function (b) {
				b.onclick = function () {
					each(g.querySelectorAll('button'), function (x) { x.setAttribute('aria-checked', String(x === b)); });
					settings[g.dataset.name] = b.dataset.val;
					save('g1090ui-smooth2', b.dataset.val);
					render();
				};
			});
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
		var html = '';
		[['what', 'What it shows'], ['read', 'How to read it'], ['normal', 'What is normal'], ['worry', 'When to look closer']].forEach(function (p) {
			if (def[p[0]]) html += '<h4>' + p[1] + '</h4><p>' + esc(def[p[0]]) + '</p>';
		});
		if (c && c.legendItems.length) {
			html += '<h4>Lines on the chart</h4><ul>';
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
			html += '<details class="tech"><summary>Technical details</summary><ul class="src">';
			shown.forEach(function (id) {
				var s = sources[id];
				html += '<li><code>' + esc(s.file) + '</code> · ' + esc(s.ds) + ' · ' + esc(s.cf.toLowerCase()) +
					(SOURCE_NOTES[id] ? '<br>' + esc(SOURCE_NOTES[id]) : '') + '</li>';
			});
			html += '</ul>' + (def.calc ? '<div class="src calc">' + esc(def.calc) + '</div>' : '') +
				'<div class="src calc">Data points every ' + esc(fmtStep(state.step)) + ', from ' + esc(state.manifest.db || '') + '</div></details>';
		}
		$('drawer-body').innerHTML = html;
		$('drawer-body').scrollTop = 0;
		$('drawer-foot').textContent = 'Tip: drag across a chart to zoom in, double-click to zoom out.';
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
					var t = u.data[0][idx];
					var html = '<div class="t">' + esc(new Date(t * 1000).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', year: state.to - state.from > 300 * DAY ? 'numeric' : undefined })) + '</div><div class="rows">';
					meta.rows.forEach(function (r) {
						if (!u.series[r.idx].show) return;
						var val, extra = '';
						if (r.band) {
							var lo = r.lo[idx], hi = r.hi[idx];
							if (lo == null || hi == null) return;
							val = meta.tip(lo) + ' - ' + meta.tip(hi);
						} else {
							var v = r.raw ? r.raw[idx] : u.data[r.idx][idx];
							if (v == null) return;
							val = meta.tip(v);
							if (r.env && r.env.lo[idx] != null && r.env.hi[idx] != null && r.env.hi[idx] !== r.env.lo[idx]) {
								extra = '<div class="sub">between ' + esc(meta.tip(r.env.lo[idx])) + ' and ' + esc(meta.tip(r.env.hi[idx])) + '</div>';
							}
						}
						html += '<div class="r"><span class="sw' + (r.band || r.box ? ' box' : '') + '" style="background:' + r.color + '"></span><span class="n">' +
							esc(r.label) + '</span><span class="val">' + esc(val) + '</span></div>' + extra;
					});
					tooltip.innerHTML = html + '</div>';
					tooltip.hidden = false;
					var rect = u.over.getBoundingClientRect();
					var x = rect.left + u.cursor.left + 16, y = rect.top + u.cursor.top - 20;
					var tw = tooltip.offsetWidth, th = tooltip.offsetHeight;
					if (x + tw > window.innerWidth - 8) x = rect.left + u.cursor.left - tw - 16;
					if (y + th > window.innerHeight - 8) y = window.innerHeight - th - 8;
					tooltip.style.left = Math.max(8, x) + 'px';
					tooltip.style.top = Math.max(60, y) + 'px';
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

	// group dense data into ~2 px buckets: the line shows the average
	function makeBuckets(x, nb) {
		var n = x.length, idx = [], bx = [];
		for (var b = 0; b < nb; b++) {
			var i0 = Math.floor(b * n / nb), i1 = Math.floor((b + 1) * n / nb);
			if (i1 <= i0) continue;
			idx.push([i0, i1]);
			bx.push(x[Math.floor((i0 + i1 - 1) / 2)]);
		}
		return { x: bx, idx: idx };
	}
	function bAgg(a, B, how) {
		if (!a || !B) return a;
		return B.idx.map(function (r) {
			var s = 0, c = 0, m = null;
			for (var i = r[0]; i < r[1]; i++) {
				var v = a[i];
				if (v == null) continue;
				s += v; c++;
				if (m == null || (how === 'max' ? v > m : v < m)) m = v;
			}
			if (!c) return null;
			return how ? m : s / c;
		});
	}

	function drawChart(c, view, ctx) {
		var spec = c.def.build(view, ctx);
		var grid = cssVar('--grid'), dim = cssVar('--dim');
		var fmt = spec.fmt || function (x) { return fmtNum(x); };
		var tip = spec.tip || fmt;

		// header: unit, and the current value unless a stat tile already shows it
		var st = spec.stat || { items: [] };
		if (state.preset && st.now != null && st.now !== '-') {
			c.now.innerHTML = esc(st.now) + '<small>' + esc(st.nowUnit || st.unit || '') + '</small>';
			c.now.hidden = false;
		} else c.now.hidden = true;
		c.card.classList.toggle('warn', st.status === 'warn');
		c.card.classList.toggle('crit', st.status === 'crit');
		c.stat.innerHTML = st.items.map(function (it) { return esc(it[0]) + ' <b>' + esc(it[1]) + '</b>'; }).join(' · ') +
			(st.unit ? ' <span>' + esc(st.unit) + '</span>' : '');
		c.stat.hidden = !st.items.length;

		// raw values for the CSV download, before any display processing
		c.csvRaw = { x: view.x, cols: [] };
		spec.lines.forEach(function (l) { if (any(l.data)) c.csvRaw.cols.push({ name: l.label, a: l.raw || l.data }); });
		(spec.bands || []).forEach(function (b) {
			if (any(b.hi)) { c.csvRaw.cols.push({ name: b.label + ' low', a: b.lo }); c.csvRaw.cols.push({ name: b.label + ' high', a: b.hi }); }
		});

		var width = c.el.clientWidth || 600;
		var nb = Math.max(60, Math.floor(width / 2));
		var B = view.x.length > nb * 1.3 ? makeBuckets(view.x, nb) : null;
		var X = B ? B.x : view.x;
		var half = smoothHalf(X.length);
		var prep = function (a, skip, how) { var r = bAgg(a, B, how); return skip ? r : smoothArr(r, half); };
		var spline = half > 0 && uPlot.paths && uPlot.paths.spline ? uPlot.paths.spline() : null;

		// the main series is drawn slightly thicker
		var mainIdx = -1;
		spec.lines.forEach(function (l, i) { if (mainIdx < 0 && l.grad) mainIdx = i; });
		if (mainIdx < 0) spec.lines.forEach(function (l, i) { if (mainIdx < 0 && !l.solid && !l.cmp && !l.dash && any(l.data)) mainIdx = i; });
		var bands = (spec.bands || []).slice();
		var data = [X], series = [{}], ubands = [], rows = [], legendItems = [];
		bands.forEach(function (b) {
			if (!any(b.hi) || !any(b.lo)) return;
			var hiIdx = data.length;
			var hi = b.env ? prep(b.hi, true, 'max') : prep(b.hi, false, null);
			var lo = b.env ? prep(b.lo, true, 'min') : prep(b.lo, false, null);
			data.push(hi, lo);
			var show = b.env ? isVisible(c.def.id, b.label.replace(/ range$/, ''), false) : isVisible(c.def.id, b.label, b.adv);
			series.push({ label: b.label + ' high', stroke: 'transparent', width: 0, points: { show: false }, show: show });
			series.push({ label: b.label + ' low', stroke: 'transparent', width: 0, points: { show: false }, show: show });
			ubands.push({ series: [hiIdx, hiIdx + 1], fill: alpha(b.color, b.a || 0.2) });
			var sw = alpha(b.color, Math.min(1, (b.a || 0.2) * 2.8));
			var row = { idx: hiIdx, band: true, hi: hi, lo: lo, label: b.env ? 'range' : b.label, color: sw, env: !!b.env };
			if (b.env) { row.envOf = b.label.replace(/ range$/, ''); rows.push(row); }
			else {
				rows.push(row);
				legendItems.push({ label: b.label, idxs: [hiIdx, hiIdx + 1], color: sw, desc: b.desc, show: show });
			}
		});
		var envRow = rows.filter(function (r) { return r.env; })[0];
		spec.lines.forEach(function (l, i) {
			if (!any(l.data)) return;
			var idx = data.length;
			data.push(prep(l.data, l.nosmooth || l.cmp, null));
			var show = isVisible(c.def.id, l.label, l.adv);
			var isMain = i === mainIdx;
			var s = { label: l.label, stroke: l.color, width: l.width || (isMain ? 2 : 1.5), points: { show: false }, show: show };
			if (l.dash) s.dash = l.dash;
			if (l.solid) { s.fill = tint(l.color, l.a || 0.75); s.width = 1; s.stroke = tint(l.color, Math.min(1, (l.a || 0.75) + 0.2)); }
			else if (l.grad) s.fill = gradFill(l.color);
			else if (l.fill) s.fill = alpha(l.color, l.fill);
			if (spline && !l.nosmooth && !l.cmp) s.paths = spline;
			series.push(s);
			var col = l.solid ? tint(l.color, l.a || 0.75) : l.color;
			var idxs = [idx];
			if (isMain && envRow) idxs.push(envRow.idx, envRow.idx + 1);
			rows.push({ idx: idx, raw: l.raw ? prep(l.raw, l.nosmooth, null) : null, label: l.label, color: col, box: !!l.solid, env: isMain ? envRow : null, cmp: !!l.cmp });
			legendItems.push({ label: l.label, idxs: idxs, color: col, desc: l.desc, show: show, dash: !!l.dash });
		});
		rows = rows.filter(function (r) { return !r.envOf; });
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
			width: width,
			height: chartHeight(c),
			legend: { show: false },
			cursor: {
				sync: { key: 'g1090ui' },
				drag: { x: true, y: false, setScale: false },
				points: { size: 8, width: 2, fill: cssVar('--panel') },
				bind: { dblclick: function () { return function () { zoomOut(); return null; }; } },
			},
			select: { show: true },
			scales: { x: { time: true }, y: { range: yRange(spec.y || {}) } },
			axes: [
				{ stroke: dim, grid: { stroke: grid, width: 1, dash: [2, 4] }, ticks: { show: false }, space: 90, font: axisFont, gap: 8 },
				{
					stroke: dim, grid: { stroke: grid, width: 1 }, ticks: { show: false }, size: 52, space: 44, gap: 8,
					font: axisFont,
					values: function (u, vals) { return vals.map(fmt); },
					incrs: spec.bytes ? BYTE_INCRS : undefined,
				},
			],
			series: series,
			bands: ubands,
			plugins: [tooltipPlugin({ rows: rows, tip: tip, title: c.def.title })],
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
	}

	function downloadCsv(id) {
		var c = state.charts[id];
		if (!c || !c.csvRaw) return;
		var cols = c.csvRaw.cols;
		var lines = ['time,' + cols.map(function (col) { return '"' + col.name.replace(/"/g, '""') + '"'; }).join(',')];
		c.csvRaw.x.forEach(function (t, i) {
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
	function zoomTo(from, to) { commitRange(from, to); }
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
	function shift(frac) {
		var d = frac * (state.to - state.from);
		commitRange(state.from + d, state.to + d);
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
		var q = (state.preset ? '?range=' + encodeURIComponent(state.preset) : '?from=' + state.from + '&to=' + state.to) +
			(state.tab !== 'overview' ? '&tab=' + state.tab : '');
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
		if (TABS.some(function (x) { return x[0] === p.get('tab'); })) state.tab = p.get('tab');
		var f = parseInt(p.get('from'), 10), t = parseInt(p.get('to'), 10);
		if (f && t && t > f) { state.preset = null; state.from = f; state.to = t; }
	}

	function rangeText(from, to) {
		var span = to - from;
		var yr = span > 200 * DAY || new Date(from * 1000).getFullYear() !== new Date().getFullYear();
		var o = { year: yr, dateOnly: span > 20 * DAY };
		return fmtTime(from, o) + ' - ' + fmtTime(to, o);
	}

	function updateRangeUi() {
		var opt = RANGE_OPTIONS.filter(function (o) { return o[0] === state.preset; })[0];
		$('range-title').textContent = opt ? opt[1] : state.preset ? presetLabel(state.preset) : rangeText(state.from, state.to);
		$('btn-range').title = rangeText(state.from, state.to) + ' · ' + fmtStep(state.step) + ' resolution';
	}

	// apply a range picked from the menu, a chart or the date picker.
	// A range that reaches the present follows live data.
	function commitRange(from, to, tolerance) {
		var n = now();
		if (to - from < 300) { var mid = (from + to) / 2; from = mid - 150; to = mid + 150; }
		state.history.push({ preset: state.preset, from: state.from, to: state.to });
		if (to >= n - (tolerance || 60)) {
			state.preset = durationKey(Math.max(300, Math.round((n - from) / 60) * 60));
		} else {
			state.preset = null;
			state.from = Math.round(from);
			state.to = Math.round(to);
		}
		refresh();
	}

	// earliest moment the database could hold data
	function earliest() {
		var t = tiersFinestFirst();
		return now() - (t.length ? t[t.length - 1].span : 3650 * DAY);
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
			'<a href="api" title="Read-only JSON / CSV API on the built-in server">API</a>',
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
		var jobs = groups.map(function (g) { return loadGroup(g, tier); });
		if (state.tab === 'overview' || state.tab === 'aircraft') loadStats();
		Promise.all(jobs).then(function (res) {
			if (token !== renderToken) return;
			var views = {}, first = null;
			groups.forEach(function (g, i) { if (res[i]) { views[g] = res[i]; first = first || res[i]; } });
			if (first) state.step = first.step;
			if (state.preset === 'all' && views.adsb) trimToData(views.adsb);
			Object.keys(views).forEach(function (g) { views[g] = makeView(views[g], state.from, state.to); });
			$('loading').hidden = true;
			updateRangeUi();
			updateStatus();
			updateFooter();
			state.lastViews = views;
			if (state.tab === 'overview') renderOverview();
			var ctx = { hasAirspy: !!(views.adsb && views.adsb.has('cpu_airspy')) };
			Object.keys(state.charts).forEach(function (id) {
				var c = state.charts[id];
				if (c.def.tab !== state.tab || state.collapsed[c.def.section]) return;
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

	// ------------------------------------------------------------ tabs

	var TABS = [['overview', 'Overview', 'grid'], ['graphs', 'Graphs', 'activity'], ['aircraft', 'Aircraft', 'plane'], ['system', 'System', 'server']];

	function buildTabs() {
		var nav = $('tabs');
		TABS.forEach(function (t) {
			var b = el('button', null, icon(t[2]) + '<span>' + esc(t[1]) + '</span>');
			b.type = 'button';
			b.setAttribute('role', 'tab');
			b.dataset.tab = t[0];
			b.title = t[1];
			b.onclick = function () { setTab(t[0]); };
			nav.appendChild(b);
		});
	}

	function setTab(name, silent) {
		state.tab = name;
		TABS.forEach(function (t) { $('tab-' + t[0]).hidden = t[0] !== name; });
		each($('tabs').children, function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === name)); });
		// the shared time range only applies to the chart pages
		closePop();
		if (silent) return;
		syncUrl();
		window.scrollTo(0, 0);
		render();
	}

	// ------------------------------------------------------------ aircraft log statistics (follow the range menu)

	var AIRLINES = {
		AAL: 'American', ACA: 'Air Canada', AFR: 'Air France', AUA: 'Austrian', AZA: 'ITA Airways', BAW: 'British Airways',
		BCS: 'European Air Transport', BEL: 'Brussels Airlines', BOX: 'AeroLogic', CFG: 'Condor', CLX: 'Cargolux', DAL: 'Delta',
		DLH: 'Lufthansa', EIN: 'Aer Lingus', ELY: 'El Al', ETD: 'Etihad', ETH: 'Ethiopian', EWG: 'Eurowings', EXS: 'Jet2',
		EZY: 'easyJet', EJU: 'easyJet Europe', EZS: 'easyJet Switzerland', FDX: 'FedEx', FIN: 'Finnair', GEC: 'Lufthansa Cargo',
		IBE: 'Iberia', ICE: 'Icelandair', KLM: 'KLM', LOG: 'Loganair', LOT: 'LOT', MSR: 'EgyptAir', NAX: 'Norwegian', NOZ: 'Norwegian',
		NSZ: 'Norwegian Sweden', NJE: 'NetJets Europe', PIA: 'PIA', QFA: 'Qantas', QTR: 'Qatar', RCH: 'US Air Force (Reach)', RRR: 'Royal Air Force',
		RYR: 'Ryanair', RUK: 'Ryanair UK', SAS: 'SAS', SIA: 'Singapore', SWR: 'Swiss', TAP: 'TAP', THY: 'Turkish', TOM: 'TUI',
		TRA: 'Transavia', TVS: 'Smartwings', UAE: 'Emirates', UAL: 'United', UPS: 'UPS', VIR: 'Virgin Atlantic', VLG: 'Vueling',
		WZZ: 'Wizz Air', WUK: 'Wizz Air UK', SHT: 'BA Shuttle', CPA: 'Cathay Pacific', JAL: 'Japan Airlines', ANA: 'All Nippon',
		KAL: 'Korean Air', AIC: 'Air India', SVA: 'Saudia', GFA: 'Gulf Air', OMA: 'Oman Air', AMX: 'Aeromexico', LAN: 'LATAM',
		AEA: 'Air Europa', BTI: 'airBaltic', CTN: 'Croatia Airlines', DAH: 'Air Algerie', RAM: 'Royal Air Maroc', TUI: 'TUIfly',
	};
	var STAT_KEYS = ['1h', '2h', '6h', '12h', '24h', '48h', '7d', '30d', '1y', 'all'];

	var statsCache = {}, statsBusy = {}, statsToken = 0;
	function statsUrl() {
		if (state.preset && STAT_KEYS.indexOf(state.preset) >= 0) return 'acstats-' + state.preset + '.json';
		return null; // custom range: asked from the built-in server
	}

	function getStats(url, api) {
		var c = statsCache[url];
		if (c && Date.now() - c.at < (c.data ? 12000 : 8000)) return Promise.resolve(c.data);
		if (statsBusy[url]) return statsBusy[url];
		var p = (api ? fetch(url, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
			: getJSON(url)).then(function (d) {
			statsCache[url] = { data: d, at: Date.now() };
			return d;
		}).catch(function () {
			statsCache[url] = { data: false, at: Date.now() };
			return false;
		}).then(function (d) { delete statsBusy[url]; return d; });
		statsBusy[url] = p;
		return p;
	}

	function loadStats() {
		var url = statsUrl();
		var job = url ? getStats(url) : getStats('api/stats?from=' + Math.floor(state.from / 60) * 60 + '&to=' + Math.floor(state.to / 60) * 60, true);
		var token = ++statsToken;
		Promise.all([job, getStats('acnow.json')]).then(function (r) {
			if (token !== statsToken) return;
			state.stats = r[0];
			state.acnow = r[1];
			state.customUnsupported = !url && r[0] === false;
			renderStatsViews();
		});
	}
	function renderStatsViews() {
		if (state.tab === 'overview') renderOverview();
		if (state.tab === 'aircraft') renderAircraft();
	}

	function rangeName() {
		var opt = RANGE_OPTIONS.filter(function (o) { return o[0] === state.preset; })[0];
		return opt ? opt[1] : state.preset ? presetLabel(state.preset) : rangeText(state.from, state.to);
	}

	function fmtCount(v) {
		if (v == null || !isFinite(v)) return '-';
		if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
		if (v >= 1e6) return (v / 1e6).toFixed(v >= 1e8 ? 0 : 1) + 'M';
		if (v >= 1e5) return (v / 1e3).toFixed(0) + 'k';
		return Math.round(v).toLocaleString('en-US');
	}
	function fmtAgoTs(t) {
		if (!t) return '-';
		var s = now() - t;
		if (s < 90) return 'just now';
		if (s < 3600) return Math.round(s / 60) + 'm ago';
		if (s < 2 * DAY) return Math.round(s / 3600) + 'h ago';
		return Math.round(s / DAY) + 'd ago';
	}
	function nmTo(v) { var u = rangeUnit(); return v == null ? null : v * 1852 * u.k; }
	function distStr(nm) { return nm == null ? '-' : fmtNum(nmTo(nm), nmTo(nm) < 10 ? 1 : 0) + ' ' + rangeUnit().u; }
	function fr24Url(a) {
		var flight = a.flight ? String(a.flight).trim() : '';
		if (a.reg) return 'https://www.flightradar24.com/data/aircraft/' + encodeURIComponent(String(a.reg).toLowerCase());
		if (flight) return 'https://www.flightradar24.com/data/flights/' + encodeURIComponent(flight.toLowerCase());
		return null;
	}
	function acName(a) {
		var main = a.reg || (a.hex ? String(a.hex).toUpperCase() : '-');
		var url = fr24Url(a);
		return '<span class="acn"><span title="ICAO address ' + esc(String(a.hex || '').toUpperCase()) + '">' + esc(main) + '</span>' +
			(a.flight ? ' <span class="dim mono">' + esc(String(a.flight).trim()) + '</span>' : '') +
			(url ? '<a class="ext" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer" title="Open ' + esc(main) + ' on Flightradar24" aria-label="Open ' + esc(main) + ' on Flightradar24">' + icon('external') + '</a>' : '') +
			'</span>';
	}
	function typeCell(a) {
		return a.type ? '<span class="mono" title="' + esc(a.desc || '') + '">' + esc(a.type) + '</span>' : '<span class="dim">-</span>';
	}

	function table(cols, rows, empty) {
		if (!rows.length) return '<div class="empty-tbl">' + esc(empty || 'Nothing in this range') + '</div>';
		var h = '<div class="tbl-wrap"><table class="tbl"><thead><tr>' + cols.map(function (c) {
			return '<th class="' + (c.cls || '') + '">' + esc(c.h) + '</th>';
		}).join('') + '</tr></thead><tbody>';
		var shade = alpha(cssVar('--fg'), 0.07);
		rows.forEach(function (r) {
			var st = r.bar != null ? ' style="background:linear-gradient(90deg,' + shade + ' ' + (r.bar * 100).toFixed(1) + '%,transparent ' + (r.bar * 100).toFixed(1) + '%)"' : '';
			h += '<tr' + st + '>' + r.cells.map(function (cell, i) {
				return '<td class="' + (cols[i].cls || '') + '">' + cell + '</td>';
			}).join('') + '</tr>';
		});
		return h + '</tbody></table></div>';
	}

	function acCard(title, ico, body, sub, opts) {
		opts = opts || {};
		return '<div class="card ac-card' + (opts.wide ? ' wide' : '') + '"><div class="card-head">' + icon(ico) +
			'<span class="card-title">' + esc(title) + '</span>' + (sub ? '<span class="card-unit">' + esc(sub) + '</span>' : '') +
			'</div><div class="card-body' + (opts.pad ? ' pad' : '') + '">' + body + '</div></div>';
	}

	function statCells(title, cells) {
		return (title ? '<div class="today-title">' + title + '</div>' : '') + cells.map(function (c) {
			return '<div class="cell" title="' + esc(c.title || '') + '"><div class="k">' + icon(c.icon) + esc(c.k) + '</div><div class="v">' + c.v +
				(c.u ? '<small>' + esc(c.u) + '</small>' : '') + '</div><div class="s">' + (c.s || '&nbsp;') + '</div></div>';
		}).join('');
	}

	// ---- overview: station health, highlights for the range, aircraft right now

	function lastVal(a) {
		if (!a) return null;
		for (var i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i];
		return null;
	}
	function lastN(a, n) {
		if (!a) return [];
		var out = [];
		for (var i = a.length - 1; i >= 0 && out.length < n; i--) if (a[i] != null) out.push(a[i]);
		return out;
	}
	var STATUS_WORD = { ok: 'OK', warn: 'Warning', crit: 'Critical', off: 'No data' };

	function renderOverview() {
		renderTiles(state.lastViews);
		renderHealth();
		renderNowCard();
	}

	// health is always about now, whatever range is selected, so it reads the newest data
	function renderHealth() {
		var card = $('health-card');
		var t2 = (state.manifest.tiers || []).filter(function (t) { return t.name === '2d' && t.updated > 0; })[0];
		var groups = state.manifest.groups || {};
		if (!t2) { card.hidden = true; return; }
		Promise.all([groups.adsb ? loadGroup('adsb', t2) : null, groups.system ? loadGroup('system', t2) : null]).then(function (r) {
			var a = r[0], sy = r[1], rows = [];
			var age = now() - lastUpdate();
			rows.push({ icon: 'clock', k: 'Data updates', v: lastUpdate() ? fmtAge(age) + ' ago' : '-',
				st: !lastUpdate() ? 'off' : age < STALE_AFTER ? 'ok' : age < 900 ? 'warn' : 'crit',
				hint: age < STALE_AFTER ? 'Graphs are up to date' : 'graphs1090 or collectd may have stopped' });
			if (a) {
				var msgs = lastVal(addnan(a.cols.msg_local, a.cols.msg_remote));
				rows.push({ icon: 'activity', k: 'Receiving', v: msgs == null ? '-' : fmtNum(msgs, 0) + ' msg/s',
					st: msgs == null ? 'off' : msgs > 0 ? 'ok' : 'crit', hint: msgs > 0 ? 'Messages are coming in' : 'No messages: check the SDR, antenna and decoder' });
				if (a.cols.msg_strong) {
					var ms = lastN(addnan(a.cols.msg_local, a.cols.msg_remote), 60), ss = lastN(a.cols.msg_strong, 60);
					var sm = ms.reduce(function (x, y) { return x + y; }, 0), sst = ss.reduce(function (x, y) { return x + y; }, 0);
					var pct = sm ? 100 * sst / sm : null;
					if (pct != null) rows.push({ icon: 'signal', k: 'Gain', v: pct.toFixed(1) + '% very strong',
						st: pct > 10 ? 'crit' : pct > 5 ? 'warn' : 'ok', hint: pct > 5 ? 'Many very strong messages: try lowering the gain' : 'Signal levels look fine' });
				}
				var cpu = lastVal(addnan(a.cols.cpu_demod, a.cols.cpu_reader, a.cols.cpu_background));
				if (cpu != null) {
					cpu = cpu / 10;
					rows.push({ icon: 'cpu', k: 'Decoder load', v: cpu.toFixed(0) + '% of a core', st: cpu >= 95 ? 'crit' : cpu >= 80 ? 'warn' : 'ok',
						hint: cpu >= 80 ? 'The decoder is close to its limit' : 'Plenty of headroom' });
				}
			}
			if (sy) {
				var t = lastVal(sy.cols.temp_cpu);
				if (t != null) {
					var tc = t / (cfg().temp_multiplier || 1000), shown = cfg().fahrenheit ? tc * 1.8 + 32 : tc;
					rows.push({ icon: 'thermometer', k: 'Temperature', v: shown.toFixed(1) + ' ' + tempUnit(), st: tc >= 80 ? 'crit' : tc >= 70 ? 'warn' : 'ok',
						hint: tc >= 70 ? 'Running hot: check cooling' : 'Cool enough' });
				}
				var du = lastVal(addnan(sy.cols.df_used, sy.cols.df_reserved)), df = lastVal(sy.cols.df_free);
				if (du != null && df != null) {
					var dp = 100 * du / (du + df);
					rows.push({ icon: 'drive', k: 'Disk space', v: dp.toFixed(0) + '% full', st: dp >= 95 ? 'crit' : dp >= 85 ? 'warn' : 'ok',
						hint: fmtBytes(df) + ' free' });
				}
				var mu = lastVal(sy.cols.mem_used), mt = lastVal(addnan(sy.cols.mem_used, sy.cols.mem_buffers, sy.cols.mem_cached, sy.cols.mem_free));
				if (mu != null && mt) {
					var mp = 100 * mu / mt;
					rows.push({ icon: 'memory', k: 'Memory', v: mp.toFixed(0) + '% used', st: mp >= 95 ? 'crit' : mp >= 90 ? 'warn' : 'ok', hint: fmtBytes(mt - mu) + ' available' });
				}
			}
			if (state.acnow) {
				var aage = now() - (state.acnow.generated || 0);
				rows.push({ icon: 'plane', k: 'Aircraft log', v: aage < 60 ? 'up to date' : fmtAge(aage) + ' behind', st: aage < 60 ? 'ok' : 'warn',
					hint: aage < 60 ? 'Reading aircraft.json' : 'Not reading aircraft.json' });
			}
			var worst = rows.some(function (x) { return x.st === 'crit'; }) ? 'crit' : rows.some(function (x) { return x.st === 'warn'; }) ? 'warn' : 'ok';
			var summary = worst === 'ok' ? 'All good' : worst === 'warn' ? 'Needs a look' : 'Problem';
			card.className = 'card health ' + (worst === 'ok' ? '' : worst);
			card.innerHTML = '<div class="card-head">' + icon('heart') + '<span class="card-title">Station health</span><span class="pill ' + worst + '">' + summary + '</span></div>' +
				'<ul class="checks">' + rows.map(function (x) {
					return '<li><span class="ck-ico ' + x.st + '">' + icon(x.icon) + '</span><span class="ck-k">' + esc(x.k) +
						'<span class="ck-h">' + esc(x.hint || '') + '</span></span><span class="ck-v">' + esc(x.v) + '</span>' +
						'<span class="pill ' + x.st + '">' + STATUS_WORD[x.st] + '</span></li>';
				}).join('') + '</ul>';
			card.hidden = false;
		});
	}

	function renderNowCard() {
		var card = $('now-card'), nowd = state.acnow;
		if (!nowd) { card.hidden = true; return; }
		var cur = nowd.list || [];
		card.innerHTML = '<div class="card-head">' + icon('radio') + '<span class="card-title">Aircraft right now</span><span class="card-unit">' +
			esc(nowd.count + ' aircraft · ' + nowd.with_pos + ' with a position' + (nowd.military ? ' · ' + nowd.military + ' military' : '')) + '</span></div>' +
			'<div class="card-body flush">' + table([{ h: 'Aircraft' }, { h: 'Type' }, { h: 'Altitude', cls: 'num' }, { h: 'Speed', cls: 'num' }, { h: 'Distance', cls: 'num' }],
				cur.slice(0, 10).map(function (a) {
					var alt = a.alt === 'ground' ? 'on ground' : a.alt != null ? Math.round(a.alt).toLocaleString('en-US') + ' ft' : '-';
					return { cells: [acName(a) + (a.mil ? '<span class="badge">military</span>' : ''), typeCell(a), esc(alt), a.gs != null ? esc(fmtNum(a.gs, 0)) + ' kt' : '-', esc(distStr(a.dist))] };
				}), 'No aircraft in range right now') + '</div>';
		card.hidden = false;
	}

	// ---- custom tooltips for the small SVG charts

	function tipHtml(title, rows) {
		return '<div class="t">' + esc(title) + '</div><div class="rows">' + rows.map(function (r) {
			return '<div class="r"><span class="sw box" style="background:' + r[0] + '"></span><span class="n">' + esc(r[1]) + '</span><span class="val">' + esc(r[2]) + '</span></div>';
		}).join('') + '</div>';
	}
	function bindSvgTips() {
		var tip = $('tooltip');
		var hideTip = function () { if (tip.dataset.svg) { tip.hidden = true; delete tip.dataset.svg; } };
		document.addEventListener('mousedown', hideTip);
		window.addEventListener('scroll', hideTip, { passive: true });
		document.addEventListener('mousemove', function (e) {
			var t = e.target.closest && e.target.closest('[data-tip]');
			if (!t || !t.closest('.svgchart')) {
				if (tip.dataset.svg) { tip.hidden = true; delete tip.dataset.svg; }
				return;
			}
			tip.innerHTML = t.getAttribute('data-tip');
			tip.dataset.svg = '1';
			tip.hidden = false;
			var x = e.clientX + 16, y = e.clientY - 10, tw = tip.offsetWidth, th = tip.offsetHeight;
			if (x + tw > window.innerWidth - 8) x = e.clientX - tw - 16;
			if (y + th > window.innerHeight - 8) y = window.innerHeight - th - 8;
			tip.style.left = Math.max(8, x) + 'px';
			tip.style.top = Math.max(60, y) + 'px';
		});
	}

	// ---- export everything for the selected range

	function downloadText(name, text, type) {
		var a = document.createElement('a');
		a.href = URL.createObjectURL(new Blob([text], { type: type }));
		a.download = name;
		document.body.appendChild(a);
		a.click();
		setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
	}
	function csvCell(v) {
		if (v == null) return '';
		if (typeof v === 'number') return String(+v.toPrecision(8));
		var s = String(v);
		return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
	}
	function exportName(ext, what) {
		var key = state.preset || (new Date(state.from * 1000).toISOString().slice(0, 10) + '_' + new Date(state.to * 1000).toISOString().slice(0, 10));
		return 'graphs1090-' + what + '-' + key + '.' + ext;
	}

	function chartData() {
		var out = { range: { from: state.from, to: state.to, label: rangeName() }, groups: {} };
		var views = state.lastViews || {};
		Object.keys(views).forEach(function (g) {
			var v = views[g], cols = {};
			(state.manifest.groups[g] || []).forEach(function (id) { var a = v.col(id); if (a) cols[id] = a; });
			out.groups[g] = { step: v.step, time: v.x, series: cols };
		});
		return out;
	}
	function chartCsv() {
		var d = chartData(), cols = [], rows = {};
		Object.keys(d.groups).forEach(function (g) {
			var gr = d.groups[g];
			Object.keys(gr.series).forEach(function (id) {
				var name = g + '.' + id;
				cols.push(name);
				gr.time.forEach(function (t, i) {
					var r = rows[t] = rows[t] || {};
					r[name] = gr.series[id][i];
				});
			});
		});
		var times = Object.keys(rows).map(Number).sort(function (a, b) { return a - b; });
		var lines = ['time,' + cols.map(csvCell).join(',')];
		times.forEach(function (t) {
			lines.push(new Date(t * 1000).toISOString() + ',' + cols.map(function (c) { return csvCell(rows[t][c]); }).join(','));
		});
		return lines.join('\n');
	}
	function statsCsv() {
		var s = state.stats;
		if (!s) return null;
		var lines = ['section,rank,name,detail,value'];
		var add = function (section, list, f) { (list || []).forEach(function (x, i) { var r = f(x); lines.push([section, i + 1, r[0], r[1], r[2]].map(csvCell).join(',')); }); };
		[['total aircraft', s.unique], ['new aircraft', s.new], ['types', s.types_count], ['flight numbers', s.flights], ['military', s.military]]
			.forEach(function (x) { lines.push(['totals', '', x[0], '', x[1]].map(csvCell).join(',')); });
		add('types', s.types, function (t) { return [t.type, t.desc, t.n]; });
		add('airlines', s.operators, function (o) { return [o.op, AIRLINES[o.op] || '', o.n]; });
		add('most seen', s.regulars, function (a) { return [a.reg || a.hex, a.type, a.visits]; });
		add('furthest nm', s.furthest, function (a) { return [a.reg || a.hex, a.type, a.value]; });
		add('highest ft', s.highest, function (a) { return [a.reg || a.hex, a.type, a.value]; });
		add('fastest kt', s.fastest, function (a) { return [a.reg || a.hex, a.type, a.value]; });
		add('new aircraft', s.newest, function (a) { return [a.reg || a.hex, a.type, new Date(a.first * 1000).toISOString()]; });
		add('military', s.military_list, function (a) { return [a.reg || a.hex, a.type, new Date(a.last * 1000).toISOString()]; });
		return lines.join('\n');
	}

	function openExport() {
		var pop = $('export-pop');
		if (openPopEl === pop) { closePop(); return; }
		var items = [
			['charts-csv', 'Graph data', 'CSV'], ['charts-json', 'Graph data', 'JSON'],
			['stats-csv', 'Aircraft statistics', 'CSV'], ['stats-json', 'Aircraft statistics', 'JSON'],
			['log-csv', 'Every logged aircraft', 'CSV'], ['log-json', 'Every logged aircraft', 'JSON'],
			['all-json', 'Everything', 'JSON'],
		];
		pop.innerHTML = '<h4>Export · ' + esc(rangeName()) + '</h4>' + items.map(function (it) {
			return '<button class="menu-item" data-x="' + it[0] + '">' + esc(it[1]) + '<span class="fmt">' + it[2] + '</span></button>';
		}).join('') + '<p class="pop-note">Every logged aircraft comes from the built-in server (port 8542).</p>';
		each(pop.querySelectorAll('.menu-item'), function (b) {
			b.onclick = function () { closePop(); doExport(b.dataset.x); };
		});
		openPop(pop, $('btn-export'), 'right');
	}

	function doExport(kind) {
		if (kind === 'charts-csv') return downloadText(exportName('csv', 'graphs'), chartCsv(), 'text/csv');
		if (kind === 'charts-json') return downloadText(exportName('json', 'graphs'), JSON.stringify(chartData()), 'application/json');
		if (kind === 'stats-csv' || kind === 'stats-json') {
			if (!state.stats) { showBanner('No aircraft statistics to export yet.'); return; }
			return kind === 'stats-csv' ? downloadText(exportName('csv', 'aircraft-stats'), statsCsv(), 'text/csv')
				: downloadText(exportName('json', 'aircraft-stats'), JSON.stringify(state.stats), 'application/json');
		}
		if (kind === 'log-csv' || kind === 'log-json') {
			var a = document.createElement('a');
			a.href = kind === 'log-csv' ? 'api/aircraft?format=csv' : 'api/aircraft?limit=0';
			a.download = kind === 'log-csv' ? 'graphs1090-aircraft.csv' : 'graphs1090-aircraft.json';
			document.body.appendChild(a);
			a.click();
			a.remove();
			return;
		}
		if (kind === 'all-json') {
			return downloadText(exportName('json', 'everything'), JSON.stringify({
				exported: new Date().toISOString(), version: state.manifest.version, graphs: chartData(),
				aircraft_stats: state.stats || null, aircraft_now: state.acnow || null,
			}), 'application/json');
		}
	}

	// ---- aircraft page

	function renderAircraft() {
		var head = $('ac-head'), tiles = $('ac-tiles'), grid = $('ac-grid'), w = state.stats, nowd = state.acnow;
		if (state.customUnsupported) {
			head.innerHTML = '';
			tiles.innerHTML = '';
			grid.innerHTML = '<div class="banner">' + icon('alert') + '<div><b>Custom ranges need the built-in server.</b> Open the page on port 8542, or pick a range from the menu.</div></div>';
			return;
		}
		if (w === undefined || w === null) { head.innerHTML = ''; tiles.innerHTML = ''; grid.innerHTML = '<div class="loading">Loading aircraft statistics...</div>'; return; }
		if (w === false) {
			head.innerHTML = '';
			tiles.innerHTML = '';
			grid.innerHTML = '<div class="banner">' + icon('alert') + '<div><b>No aircraft statistics yet.</b> The aircraft log reads the decoder\'s aircraft.json. ' +
				'If it cannot find it, set <code>AIRCRAFT_DIR</code> in <code>/etc/default/graphs1090-ui</code>.</div></div>';
			return;
		}
		var label = rangeName();
		head.innerHTML = '<span class="meta">' + esc(label) + ' · logging since ' + esc(w.since ? fmtTime(w.since, { year: true, dateOnly: true }) : '-') +
			' · ' + esc(fmtCount(w.logged)) + ' aircraft logged' + (w.detail === 'day' ? ' · daily detail' : '') + (nowd && nowd.source ? ' · ' + esc(nowd.source) : '') + '</span>';

		tiles.className = 'today';
		tiles.innerHTML = statCells('', [
			{ k: 'Total aircraft', icon: 'plane', v: esc(fmtCount(w.unique)) },
			{ k: 'New aircraft', icon: 'sparkles', v: esc(fmtCount(w.new)) },
			{ k: 'Aircraft types', icon: 'tag', v: esc(fmtCount(w.types_count)) },
			{ k: 'Flight numbers', icon: 'list', v: esc(fmtCount(w.flights)) },
			{ k: 'Military aircraft', icon: 'shield', v: esc(fmtCount(w.military)) },
		]);

		var unit = w.series ? w.series.unit : 'day';
		var html = acCard('Total aircraft per ' + unit, 'calendar', seriesSvg(w.series), '', { pad: true, wide: true });
		var topT = (w.types || [])[0];
		html += acCard('Most common types', 'tag',
			table([{ h: '#', cls: 'rank' }, { h: 'Type' }, { h: 'Description' }, { h: 'Aircraft', cls: 'num' }],
				(w.types || []).map(function (t, i) {
					return { bar: topT ? t.n / topT.n : 0, cells: [String(i + 1), '<span class="mono">' + esc(t.type) + '</span>', '<span class="dim">' + esc(t.desc || '') + '</span>', esc(fmtCount(t.n))] };
				}), 'No type information. Types need readsb with an aircraft database (--db-file).'));
		var topO = (w.operators || [])[0];
		html += acCard('Most common airlines', 'building',
			table([{ h: '#', cls: 'rank' }, { h: 'Code' }, { h: 'Airline' }, { h: 'Aircraft', cls: 'num' }, { h: 'Flights', cls: 'num' }],
				(w.operators || []).map(function (o, i) {
					return { bar: topO ? o.n / topO.n : 0, cells: [String(i + 1), '<span class="mono">' + esc(o.op) + '</span>', '<span class="dim">' + esc(AIRLINES[o.op] || '') + '</span>', esc(fmtCount(o.n)), esc(fmtCount(o.flights))] };
				}), 'No airline callsigns in this range'));
		html += acCard('Most seen aircraft', 'repeat',
			table([{ h: '#', cls: 'rank' }, { h: 'Aircraft' }, { h: 'Type' }, { h: 'Times seen', cls: 'num' }, { h: 'Days', cls: 'num' }],
				(w.regulars || []).map(function (a, i) { return { cells: [String(i + 1), acName(a), typeCell(a), esc(fmtCount(a.visits)), esc(fmtCount(a.days))] }; })));
		html += acCard('Furthest aircraft', 'crosshair',
			table([{ h: '#', cls: 'rank' }, { h: 'Aircraft' }, { h: 'Type' }, { h: 'Distance', cls: 'num' }],
				(w.furthest || []).map(function (a, i) { return { cells: [String(i + 1), acName(a), typeCell(a), esc(distStr(a.value))] }; })));
		html += acCard('Highest aircraft', 'mountain',
			table([{ h: '#', cls: 'rank' }, { h: 'Aircraft' }, { h: 'Type' }, { h: 'Altitude', cls: 'num' }],
				(w.highest || []).map(function (a, i) { return { cells: [String(i + 1), acName(a), typeCell(a), esc(Math.round(a.value).toLocaleString('en-US')) + ' ft'] }; })));
		html += acCard('Fastest aircraft', 'zap',
			table([{ h: '#', cls: 'rank' }, { h: 'Aircraft' }, { h: 'Type' }, { h: 'Speed', cls: 'num' }],
				(w.fastest || []).map(function (a, i) { return { cells: [String(i + 1), acName(a), typeCell(a), esc(fmtNum(a.value, 0)) + ' kt'] }; })));
		html += acCard('Time at each altitude', 'mountain', altSvg(w.altitudes), '', { pad: true });
		if ((w.newest || []).length) html += acCard('New aircraft', 'sparkles',
			table([{ h: 'Aircraft' }, { h: 'Type' }, { h: 'First seen', cls: 'num' }],
				(w.newest || []).map(function (a) { return { cells: [acName(a), typeCell(a), '<span title="' + esc(fmtTime(a.first, { year: true })) + '">' + esc(fmtAgoTs(a.first)) + '</span>'] }; }),
				'No new aircraft in this range'));
		if ((w.military_list || []).length) html += acCard('Military aircraft', 'shield',
			table([{ h: 'Aircraft' }, { h: 'Type' }, { h: 'Last seen', cls: 'num' }],
				(w.military_list || []).map(function (a) { return { cells: [acName(a), typeCell(a), esc(fmtAgoTs(a.last))] }; }),
				'No military aircraft in this range'));
		if (w.by_hour) html += acCard('Busiest hours', 'clock', hourSvg(w.by_hour, w.by_hour_typical || {}), 'average aircraft in each hour of the day', { pad: true, wide: true });
		grid.innerHTML = html;
	}

	// ---- small SVG charts for the aircraft page

	function niceStep(max, target) {
		var raw = max / target, p = Math.pow(10, Math.floor(Math.log10(raw)));
		var m = raw / p;
		return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
	}

	function altSvg(alts) {
		var keys = Object.keys(alts || {});
		if (!keys.length) return '<div class="empty-tbl">No altitude data in this range</div>';
		var maxB = 0, total = 0;
		keys.forEach(function (k) { total += alts[k]; if (+k > maxB) maxB = +k; });
		maxB = Math.max(maxB, 40);
		var W = 600, H = 150, pad = 22, bw = (W - 10) / (maxB + 1), maxV = 0;
		for (var b = 0; b <= maxB; b++) maxV = Math.max(maxV, (alts[String(b)] || 0) / total);
		var h = '<svg class="svgchart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Share of time spent at each altitude">';
		for (var i = 0; i <= maxB; i++) {
			var v = (alts[String(i)] || 0) / total, bh = maxV ? v / maxV * (H - pad - 6) : 0;
			h += '<rect class="bar" data-tip="' + esc(tipHtml(Math.round(i * 1000).toLocaleString('en-US') + ' - ' + Math.round(i * 1000 + 999).toLocaleString('en-US') + ' ft', [[C(1), 'Share of time', (100 * v).toFixed(1) + '%']])) + '" x="' + (5 + i * bw + 0.5).toFixed(1) + '" y="' + (H - pad - bh).toFixed(1) + '" width="' + Math.max(1, bw - 1.5).toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="1.5" fill="' + C(1) + '" fill-opacity=".75">' +
				'</rect>';
		}
		h += '<line class="grid-l" x1="5" x2="' + (W - 5) + '" y1="' + (H - pad) + '" y2="' + (H - pad) + '"/>';
		for (var k = 0; k <= maxB; k += 10) {
			var anchor = k === 0 ? 'start' : k + 10 > maxB ? 'end' : 'middle';
			var lx = k === 0 ? 5 : 5 + k * bw + bw / 2;
			h += '<text x="' + lx.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="' + anchor + '">' + (k ? k + 'k ft' : 'ground') + '</text>';
		}
		return h + '</svg>';
	}

	function seriesSvg(series) {
		var bins = (series && series.bins) || [];
		if (!bins.length) return '<div class="empty-tbl">Nothing logged in this range yet</div>';
		var unit = series.unit, W = 1000, H = 160, pad = 22, n = bins.length;
		var bw = (W - 10) / n, maxV = 0;
		bins.forEach(function (d) { if (d.unique > maxV) maxV = d.unique; });
		var step = niceStep(maxV || 1, 3);
		var label = function (d) {
			if (unit === 'hour') return fmtClock(d.t);
			var dt = new Date(d.day + 'T12:00:00');
			return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
		};
		var h = '<svg class="svgchart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Different aircraft per ' + unit + '">';
		for (var g = step; g <= maxV; g += step) {
			var gy = H - pad - g / maxV * (H - pad - 8);
			h += '<line class="grid-l" x1="5" x2="' + (W - 5) + '" y1="' + gy.toFixed(1) + '" y2="' + gy.toFixed(1) + '" stroke-dasharray="2 4"/><text x="' + (W - 6) + '" y="' + (gy - 3).toFixed(1) + '" text-anchor="end">' + fmtCount(g) + '</text>';
		}
		var barW = Math.max(1, Math.min(bw * 0.8, 120));
		bins.forEach(function (d, i) {
			var x = 5 + i * bw + (bw - barW) / 2, uh = maxV ? d.unique / maxV * (H - pad - 8) : 0, nh = maxV ? Math.min(d.new, d.unique) / maxV * (H - pad - 8) : 0;
			var tip = tipHtml(unit === 'hour' ? fmtTime(d.t) : label(d), [
				[cssVar('--muted'), 'Total aircraft', fmtCount(d.unique)], [C(1), 'New aircraft', fmtCount(d.new)]]);
			h += '<g data-tip="' + esc(tip) + '"><rect class="bar" x="' + x.toFixed(1) + '" y="' + (H - pad - uh).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + Math.max(0, uh - nh).toFixed(1) + '" rx="1.5" fill="' + cssVar('--muted') + '" fill-opacity=".5"/>' +
				'<rect class="bar" x="' + x.toFixed(1) + '" y="' + (H - pad - nh).toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + nh.toFixed(1) + '" rx="1.5" fill="' + C(1) + '"/></g>';
		});
		h += '<line class="grid-l" x1="5" x2="' + (W - 5) + '" y1="' + (H - pad) + '" y2="' + (H - pad) + '"/>';
		// a few labels, never overlapping
		var maxLabels = Math.min(n, 10), seen = {};
		for (var j = 0; j < maxLabels; j++) {
			var idx = maxLabels === 1 ? 0 : Math.round(j * (n - 1) / (maxLabels - 1));
			if (seen[idx]) continue;
			seen[idx] = 1;
			var cx = 5 + idx * bw + bw / 2;
			var anchor = n === 1 ? 'middle' : j === 0 ? 'start' : j === maxLabels - 1 ? 'end' : 'middle';
			if (bw > 60) anchor = 'middle';
			else if (anchor === 'start') cx = Math.max(5, cx - bw / 2);
			else if (anchor === 'end') cx = Math.min(W - 5, cx + bw / 2);
			h += '<text x="' + cx.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="' + anchor + '">' + esc(label(bins[idx])) + '</text>';
		}
		h += '</svg><div class="legend-inline"><span><i style="background:' + cssVar('--muted') + ';opacity:.5"></i>Seen before</span><span><i style="background:' + C(1) + '"></i>New</span></div>';
		return h;
	}

	function hourSvg(avg, typical) {
		var W = 1000, H = 150, pad = 22, bw = (W - 10) / 24, maxV = 0, nowH = new Date().getHours();
		for (var i = 0; i < 24; i++) maxV = Math.max(maxV, avg[String(i)] || 0, typical[String(i)] || 0);
		if (!maxV) return '<div class="empty-tbl">Nothing logged in this range yet</div>';
		var y = function (v) { return H - pad - v / maxV * (H - pad - 8); };
		var h = '<svg class="svgchart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Aircraft per hour of the day">';
		for (var j = 0; j < 24; j++) {
			var v = avg[String(j)], x = 5 + j * bw + 2;
			if (v == null) continue;
			h += '<rect class="bar" data-tip="' + esc(tipHtml((j < 10 ? '0' : '') + j + ':00 - ' + (j < 10 ? '0' : '') + j + ':59', [[C(1), 'Selected range', fmtNum(v, 0)], [cssVar('--muted'), 'Last 4 weeks', fmtNum(typical[String(j)], 0)]])) + '" x="' + x.toFixed(1) + '" y="' + y(v).toFixed(1) + '" width="' + (bw - 4).toFixed(1) + '" height="' + (H - pad - y(v)).toFixed(1) + '" rx="2" fill="' + C(1) + '" fill-opacity="' + (j === nowH ? 0.5 : 0.8) + '"></rect>';
		}
		var pts = [];
		for (var k = 0; k < 24; k++) if (typical[String(k)] != null) pts.push((5 + k * bw + bw / 2).toFixed(1) + ',' + y(typical[String(k)]).toFixed(1));
		if (pts.length > 1) h += '<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + cssVar('--muted') + '" stroke-width="1.5" stroke-dasharray="5 4"/>';
		h += '<line class="grid-l" x1="5" x2="' + (W - 5) + '" y1="' + (H - pad) + '" y2="' + (H - pad) + '"/>';
		for (var t = 0; t < 24; t += 3) h += '<text x="' + (5 + t * bw + bw / 2).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle">' + (t < 10 ? '0' : '') + t + ':00</text>';
		h += '</svg><div class="legend-inline"><span><i style="background:' + C(1) + '"></i>Selected range</span><span><i style="background:none;border-top:2px dashed ' + cssVar('--muted') + ';height:0;border-radius:0"></i>Last 4 weeks</span></div>';
		return h;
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
		$('status').onclick = goLive;
		$('btn-range').onclick = function (e) { e.stopPropagation(); openRange(); };
		$('btn-export').onclick = function (e) { e.stopPropagation(); openExport(); };
		bindSvgTips();
		buildTabs();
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
		$('drawer-bd').addEventListener('pointerdown', function (e) { e.preventDefault(); closeInfo(); });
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
			setTab(state.tab, true);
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
	setInterval(poll, 15000);
	setInterval(function () { if (!document.hidden) updateStatus(); }, 1000);
})();
