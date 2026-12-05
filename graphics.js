/* graphics.js — Canvas curve view with channels, cursors, zoom. Exposes window.GraphicsView. */
(function (global) {
  'use strict';
  var PALETTE = ['#b800b8', '#0a6ebd', '#2b7a2b', '#d06a00', '#7b2fbe', '#00838f', '#c62828', '#4e5f70'];

  function GraphicsView(canvas, opt) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.opt = opt || {};
    this.series = [];          // [{name, unit, color, points:[{t,v}]}]
    this.showGrid = true;
    this.viewStart = null; this.viewEnd = null;
    this.zoomRanges = [];      // per-channel {min,max}
    this.cursorMode = 0;       // 0 none, 1 single, 2 dual
    this.cursors = [];
    this.hoverT = null;
    this.hoverY = null;
    this.highlightName = null;
    this.onHover = this.opt.onHover || function () {};
    this.dragCursor = null;
    this.dragPan = null;
    this.selection = null;
    this.tool = 'pan';
    this.onCursor = this.opt.onCursor || function () {};
    this._bind();
  }

  GraphicsView.prototype.setSeries = function (series) {
    this.series = series || [];
    this.zoomRanges = [];
    this.fitAll();
  };
  GraphicsView.prototype.clampCursors = function () {
    var span = this.viewEnd - this.viewStart;
    if (!isFinite(span) || span <= 0) return;
    var pad = span * 0.02;
    var lo = this.viewStart + pad, hi = this.viewEnd - pad;
    this.cursors = (this.cursors || []).map(function (t) {
      return Math.max(lo, Math.min(hi, t));
    });
  };
  GraphicsView.prototype.fitAll = function () {
    var lo = Infinity, hi = -Infinity;
    this.series.forEach(function (s) {
      s.points.forEach(function (p) { if (p.t < lo) lo = p.t; if (p.t > hi) hi = p.t; });
    });
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    if (hi - lo < 1e-9) hi = lo + 1;
    this.viewStart = lo; this.viewEnd = hi;
    this.zoomRanges = [];
    this.clampCursors();
    this.draw();
  };
  GraphicsView.prototype.fitX = function () { this.viewStart = null; this.viewEnd = null; this.fitAll(); };
  GraphicsView.prototype.fitY = function () { this.zoomRanges = []; this.draw(); };

  GraphicsView.prototype._bind = function () {
    var self = this, c = this.canvas;
    function pt(ev) {
      var r = c.getBoundingClientRect();
      return { x: ev.clientX - r.left, y: ev.clientY - r.top };
    }
    c.addEventListener('mousedown', function (ev) {
      var p = pt(ev);
      if (ev.button === 1) { self.dragPan = { x: p.x, s: self.viewStart, e: self.viewEnd }; ev.preventDefault(); return; }
      if (ev.button !== 0) return;
      if (self.cursorMode > 0) {
        var t = self._tAt(p.x), best = -1, bd = 14;
        self.cursors.forEach(function (cur, i) {
          var x = self._xAt(cur); if (Math.abs(x - p.x) < bd) { bd = Math.abs(x - p.x); best = i; }
        });
        if (best >= 0) { self.dragCursor = best; return; }
        if (self.cursorMode === 1) { self.cursors = [t]; self.dragCursor = 0; self.draw(); self._emit(); return; }
        if (self.cursors.length < 2) { self.cursors.push(t); self.dragCursor = self.cursors.length - 1; }
      }
      if (self.tool === 'select') self.selection = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    });
    window.addEventListener('mousemove', function (ev) {
      var p = pt(ev);
      if (self.dragPan) {
        var w = self.dragPan.e - self.dragPan.s;
        var dx = (p.x - self.dragPan.x) / c.clientWidth * w;
        self.viewStart = self.dragPan.s - dx; self.viewEnd = self.dragPan.e - dx;
        self.clampCursors();
        self.draw(); return;
      }
      if (self.dragCursor !== null) { self.cursors[self.dragCursor] = self._tAt(p.x); self.draw(); self._emit(); return; }
      if (self.selection) { self.selection.x1 = p.x; self.selection.y1 = p.y; self.draw(); return; }
      self.hoverT = self._tAt(p.x); self.hoverY = p.y; self.draw();
      self._emitHover();
    });
    window.addEventListener('mouseup', function (ev) {
      if (self.dragPan) self.dragPan = null;
      if (self.dragCursor !== null) { self.dragCursor = null; self._emit(); }
      if (self.selection) {
        var s = self.selection; self.selection = null;
        if (Math.abs(s.x1 - s.x0) > 8 && Math.abs(s.y1 - s.y0) > 8) {
          var t0 = Math.min(self._tAt(s.x0), self._tAt(s.x1)), t1 = Math.max(self._tAt(s.x0), self._tAt(s.x1));
          self.viewStart = t0; self.viewEnd = t1;
          var top = Math.min(s.y0, s.y1), bot = Math.max(s.y0, s.y1);
          var channels = self._channels();
          channels.forEach(function (ch, i) {
            if (top >= ch.y && top <= ch.y + ch.h && bot >= ch.y && bot <= ch.y + ch.h) {
              var r = self.zoomRanges[i] || ch.range;
              var span = r.max - r.min;
              var yy0 = (top - ch.y) / ch.h, yy1 = (bot - ch.y) / ch.h;
              self.zoomRanges[i] = { min: r.max - span * yy1, max: r.max - span * yy0 };
            }
          });
          self.draw();
        }
      }
    });
    c.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var p = pt(ev), t = self._tAt(p.x);
      var span = self.viewEnd - self.viewStart;
      var f = ev.deltaY > 0 ? 1.2 : 1 / 1.2;
      var ns = t - (t - self.viewStart) * f, ne = t + (self.viewEnd - t) * f;
      self.viewStart = ns; self.viewEnd = ne;
      self.clampCursors();
      self.draw(); self._emit();
    }, { passive: false });
    c.addEventListener('dblclick', function () { self.fitAll(); });
    c.addEventListener('mouseleave', function () {
      self.hoverT = null; self.hoverY = null; self.dragCursor = null;
      self.draw(); self._emitHover();
    });
  };

  GraphicsView.prototype._emit = function () {
    this.onCursor(this.cursors.slice(), this.cursorMode);
  };
  GraphicsView.prototype._emitHover = function () {
    this.onHover(this.hoverT, this.hoverY);
  };
  GraphicsView.prototype._channels = function () {
    var n = this.series.length || 1, H = this.canvas.clientHeight;
    var head = 18, foot = 18, gap = 2;
    var h = Math.max(30, (H - head - foot - gap * (n - 1)) / n);
    return this.series.map(function (s, i) { return { y: head + i * (h + gap), h: h, series: s }; });
  };
  GraphicsView.prototype._range = function (i) {
    if (this.zoomRanges[i]) return this.zoomRanges[i];
    var pts = this.series[i].points, lo = Infinity, hi = -Infinity;
    pts.forEach(function (p) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; });
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    if (hi - lo < 1e-9) { hi = lo + 1; lo -= 1; }
    var pad = (hi - lo) * 0.1;
    return { min: lo - pad, max: hi + pad };
  };
  GraphicsView.prototype._xAt = function (t) {
    var L = 62, R = 14, W = this.canvas.clientWidth - L - R;
    return L + (t - this.viewStart) / (this.viewEnd - this.viewStart) * W;
  };
  GraphicsView.prototype._tAt = function (x) {
    var L = 62, R = 14, W = this.canvas.clientWidth - L - R;
    return this.viewStart + (x - L) / W * (this.viewEnd - this.viewStart);
  };

  GraphicsView.prototype.draw = function () {
    var c = this.canvas, dpr = window.devicePixelRatio || 1;
    var w = c.clientWidth, h = c.clientHeight;
    if (w < 10 || h < 10) return;   // panel is collapsed / hidden — nothing to paint
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    }
    var g = this.ctx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
    if (!this.series.length) return;

    var L = 62, R = 14, plotW = w - L - R;
    var channels = this._channels();
    var self = this;

    channels.forEach(function (ch, i) {
      var range = self._range(i);
      g.fillStyle = i % 2 ? '#fcfcfc' : '#fff';
      g.fillRect(0, ch.y, w, ch.h);
      g.strokeStyle = '#e2e2e2'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, ch.y + ch.h + .5); g.lineTo(w, ch.y + ch.h + .5); g.stroke();

      if (self.showGrid) {
        g.strokeStyle = '#f0f0f0'; g.setLineDash([2, 3]);
        for (var k = 1; k < 4; k++) {
          var yy = ch.y + ch.h * k / 4;
          g.beginPath(); g.moveTo(L, yy + .5); g.lineTo(w - R, yy + .5); g.stroke();
        }
        for (var q = 1; q < 5; q++) {
          var xx = L + plotW * q / 5;
          g.beginPath(); g.moveTo(xx + .5, ch.y); g.lineTo(xx + .5, ch.y + ch.h); g.stroke();
        }
        g.setLineDash([]);
      }
      // left axis labels — inset so labels never bleed into the adjacent channel
      g.fillStyle = '#777'; g.font = '10px Consolas, monospace'; g.textAlign = 'right'; g.textBaseline = 'middle';
      var padTop = 9, padBot = 7, inner = ch.h - padTop - padBot;
      var ticks = inner > 70 ? 4 : 2;
      for (var m = 0; m <= ticks; m++) {
        var v = range.max - (range.max - range.min) * m / ticks;
        var yy2 = ch.y + padTop + inner * m / ticks;
        g.fillText(fmtTick(v), L - 5, yy2);
      }
      // channel label — suppressed in Curve view (signal names live in the side list)
      if (!self.hideLabels && ch.series.showLabel !== false) {
        g.textAlign = 'left'; g.fillStyle = ch.series.color; g.font = '11px "Segoe UI", sans-serif';
        g.fillText(ch.series.name + (ch.series.unit ? '  [' + ch.series.unit + ']' : ''), L + 4, ch.y + 8);
      }

      // curve
      g.save();
      g.beginPath(); g.rect(L, ch.y, plotW, ch.h); g.clip();
      g.strokeStyle = ch.series.color;
      g.lineWidth = (self.highlightName && ch.series.name === self.highlightName) ? 2.8 : 1.4;
      g.beginPath();
      var started = false, inView = 0;
      ch.series.points.forEach(function (p) {
        if (p.t < self.viewStart || p.t > self.viewEnd) return;
        var x = self._xAt(p.t);
        var y = ch.y + ch.h - (p.v - range.min) / (range.max - range.min) * ch.h;
        if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
        inView++;
      });
      g.stroke();
      g.restore();
      if (inView === 0) {
        g.fillStyle = '#aaa'; g.font = '10px "Segoe UI", sans-serif'; g.textAlign = 'center';
        g.fillText('(no data in view)', L + plotW / 2, ch.y + ch.h / 2);
      }
    });

    // separator
    g.strokeStyle = '#000'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(L, 17.5); g.lineTo(w - R, 17.5); g.stroke();

    // time axis
    g.fillStyle = '#666'; g.font = '10px Consolas, monospace'; g.textBaseline = 'top';
    for (var q2 = 0; q2 <= 5; q2++) {
      var t = self.viewStart + (self.viewEnd - self.viewStart) * q2 / 5;
      var tt = t.toFixed(self.viewEnd - self.viewStart < 10 ? 2 : 1) + 's';
      // 首尾两端改为向内对齐，否则标签一半会落到画布外被裁掉
      g.textAlign = q2 === 0 ? 'left' : (q2 === 5 ? 'right' : 'center');
      g.fillText(tt, q2 === 0 ? L : (q2 === 5 ? w - R : self._xAt(t)), h - 15);
    }

    // cursors — clamped to the plot rect so they never paint outside it (feedback #2)
    var plotTop = 18, plotBottom = h - 18;
    var cx = self.cursors.map(function (t) {
      return Math.max(L, Math.min(self._xAt(t), w - R));
    });
    if (self.cursorMode === 2 && self.cursors.length >= 2 &&
        self.cursors[0] >= self.viewStart && self.cursors[0] <= self.viewEnd &&
        self.cursors[1] >= self.viewStart && self.cursors[1] <= self.viewEnd) {
      var a = Math.min(cx[0], cx[1]), b = Math.max(cx[0], cx[1]);
      if (b > a) { g.fillStyle = 'rgba(0,131,143,.08)'; g.fillRect(a, plotTop, b - a, plotBottom - plotTop); }
    }
    self.cursors.forEach(function (t, i) {
      if (t < self.viewStart || t > self.viewEnd) return;
      var x = cx[i];
      var color = i === 0 ? '#d81b60' : '#00838f';
      g.strokeStyle = color; g.lineWidth = 1;
      g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(x, plotTop); g.lineTo(x, plotBottom); g.stroke();
      g.setLineDash([]);
      // handle at the top
      g.fillStyle = color;
      g.beginPath(); g.moveTo(x - 4, plotTop); g.lineTo(x + 4, plotTop); g.lineTo(x, plotTop + 5); g.closePath(); g.fill();
      g.font = '10px Consolas, monospace';
      var label = (i === 0 ? 'A ' : 'B ') + t.toFixed(3) + ' s';
      var tw = g.measureText(label).width;
      var close = self.cursorMode === 2 && cx.length >= 2 && Math.abs(cx[0] - cx[1]) < tw + 14;
      var ly = (i === 1 && close) ? plotTop + 28 : plotTop + 13;
      // A extends to the LEFT of its line, B to the RIGHT — they never overlap
      var lx = (i === 0) ? x - tw - 5 : x + 5;
      lx = Math.max(L + 2, Math.min(lx, w - R - tw - 2));
      g.fillStyle = 'rgba(255,255,255,.9)';
      g.fillRect(lx - 2, ly - 9, tw + 4, 13);
      g.fillStyle = color;
      g.textAlign = 'left'; g.textBaseline = 'middle';
      g.fillText(label, lx, ly - 2.5);
    });

    // single cursor: show the value on EVERY channel so signals can be compared
    // at the same instant. The hover bubble is suppressed while this is active.
    if (self.cursorMode === 1 && self.cursors.length === 1) {
      var ct = self.cursors[0];
      if (ct >= self.viewStart && ct <= self.viewEnd) {
        var cxp = Math.max(L, Math.min(self._xAt(ct), w - R));
        channels.forEach(function (ch, ci) {
          var nearest = null, bd = Infinity;
          ch.series.points.forEach(function (p) { var d = Math.abs(p.t - ct); if (d < bd) { bd = d; nearest = p; } });
          if (!nearest) return;
          var range = self._range(ci);
          var y = ch.y + ch.h - (nearest.v - range.min) / (range.max - range.min) * ch.h;
          g.fillStyle = ch.series.color;
          g.beginPath(); g.arc(cxp, y, 3.4, 0, Math.PI * 2); g.fill();
          g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke();
          var txt = fmtTick(nearest.v);
          g.font = '10px Consolas, monospace'; g.textAlign = 'left'; g.textBaseline = 'middle';
          var tw = g.measureText(txt).width;
          var tx = Math.min(cxp + 7, w - R - tw - 4);
          g.fillStyle = 'rgba(255,255,255,.92)';
          g.fillRect(tx - 2, y - 7, tw + 4, 13);
          g.fillStyle = ch.series.color;
          g.fillText(txt, tx, y);
        });
      }
    }

    // hover: only the channel under the pointer (CANoe style), plus a readout
    if (self.hoverT !== null && self.hoverY !== null && self.dragCursor === null &&
        !(self.cursorMode === 1 && self.cursors.length === 1) &&
        self.hoverT >= self.viewStart && self.hoverT <= self.viewEnd) {
      var hit = null, hitIdx = -1;
      channels.forEach(function (ch, ci) {
        if (self.hoverY >= ch.y && self.hoverY <= ch.y + ch.h) { hit = ch; hitIdx = ci; }
      });
      if (hit) {
        var nearest = null, bd = Infinity;
        hit.series.points.forEach(function (p) {
          var d = Math.abs(p.t - self.hoverT); if (d < bd) { bd = d; nearest = p; }
        });
        if (nearest) {
          var range = self._range(hitIdx);
          var xh = self._xAt(nearest.t);
          var yh = hit.y + hit.h - (nearest.v - range.min) / (range.max - range.min) * hit.h;
          g.fillStyle = hit.series.color;
          g.beginPath(); g.arc(xh, yh, 3.4, 0, Math.PI * 2); g.fill();
          g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke();
          // readout: name + time + value, anchored near the dot
          var txt = hit.series.name + '   t=' + nearest.t.toFixed(3) + ' s   v=' + fmtTick(nearest.v);
          g.font = '10.5px Consolas, monospace';
          var tw = g.measureText(txt).width;
          var bx = Math.min(xh + 8, w - tw - 12), by = Math.max(hit.y + 12, Math.min(yh - 8, hit.y + hit.h - 20));
          g.fillStyle = 'rgba(255,255,255,.92)';
          g.strokeStyle = 'rgba(0,0,0,.12)';
          g.fillRect(bx - 4, by - 10, tw + 8, 15);
          g.strokeRect(bx - 4, by - 10, tw + 8, 15);
          g.fillStyle = hit.series.color;
          g.textAlign = 'left'; g.textBaseline = 'middle';
          g.fillText(txt, bx, by - 2.5);
        }
      }
    }

    // selection rectangle
    if (self.selection) {
      var s = self.selection;
      g.fillStyle = 'rgba(10,110,189,.10)'; g.strokeStyle = '#0a6ebd'; g.lineWidth = 1;
      g.setLineDash([3, 2]);
      g.fillRect(s.x0, s.y0, s.x1 - s.x0, s.y1 - s.y0);
      g.strokeRect(s.x0, s.y0, s.x1 - s.x0, s.y1 - s.y0);
      g.setLineDash([]);
    }
  };

  function fmtTick(v) {
    if (!isFinite(v)) return '—';
    var a = Math.abs(v);
    if (a >= 1e6 || (a > 0 && a < 1e-3)) return v.toExponential(1);
    if (a >= 100) return v.toFixed(0);
    if (a >= 1) return v.toFixed(2);
    return v.toFixed(3);
  }

  global.GraphicsView = GraphicsView;
  global.GRAPH_PALETTE = PALETTE;
})(window);
