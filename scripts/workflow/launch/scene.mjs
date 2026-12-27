// Runs in a fresh, offline canvas. All positions are expressed in a 1280 × 720
// design space, then sampled at 1.5x. Nothing depends on the wall clock.
export function setup({ copy, fps }) {
  const canvas = document.querySelector("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.scale(1.5, 1.5);
  const ink = "#10172e",
    blue = "#2343de",
    paper = "#fffefa",
    muted = "#515977",
    green = "#086755";
  const clamp = (x) => Math.max(0, Math.min(1, x));
  function ease(x) {
    const t = clamp(x);
    return t * t * (3 - 2 * t);
  }
  const two = (n) => String(n).padStart(2, "0");
  const sans = '"Nimbus Sans", "Liberation Sans", sans-serif';
  const serif = 'C059, "Liberation Serif", serif';
  const mono = '"Liberation Mono", monospace';

  function box(x, y, w, h, r, fill) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fillStyle = fill;
    ctx.fill();
  }
  function path(points, color, width = 2) {
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
  }
  function dot(x, y, r, color) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  function label(value, x, y, size, color, width, face = sans, style = "bold") {
    ctx.font = `${style} ${size}px ${face}`;
    const scale = Math.min(1, width / ctx.measureText(value).width);
    ctx.font = `${style} ${size * scale}px ${face}`;
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  }

  function background(t) {
    box(0, 0, 1280, 720, 0, "#f6f6ee");
    const light = ctx.createRadialGradient(990, 355, 50, 990, 355, 590);
    light.addColorStop(0, "#99afff");
    light.addColorStop(0.55, "#d9e3ff");
    light.addColorStop(1, "#d9e3ff00");
    box(0, 0, 1280, 720, 0, light);
    ctx.save();
    ctx.translate(963, 361);
    ctx.rotate(-0.52 + 0.04 * Math.sin(t));
    for (let i = 0; i < 5; i++) {
      const a = 293 + i * 19,
        b = 164 + i * 16;
      ctx.beginPath();
      ctx.ellipse(0, 0, a, b, 0, 0, Math.PI * 2);
      ctx.strokeStyle = "#2444ba35";
      ctx.lineWidth = 1;
      ctx.stroke();
      const angle = t * 0.44 + i * 2.2;
      dot(
        a * Math.cos(angle),
        b * Math.sin(angle),
        i === 3 ? 7 : 3,
        i === 3 ? "#ff6b3b" : blue,
      );
    }
    ctx.restore();
    // A moving pair of folded bands makes an original geometric mark.
    ctx.save();
    ctx.translate(86, 47);
    ctx.transform(1, 0, -0.38, 1, 0, 0);
    box(0, 0, 12, 34, 2, ink);
    box(16, 0, 12, 23, 2, blue);
    ctx.restore();
    label(copy.product, 124, 76, 31, ink, 345);
    label("PRODUCT PREVIEW", 1045, 70, 16, ink, 185, mono);
    path(
      [
        [1004, 64],
        [1030, 64],
      ],
      blue,
      3,
    );
  }

  function shell(offset, fill, index, fan) {
    ctx.save();
    ctx.translate(-offset * 0.55, offset);
    ctx.rotate((index - 1) * fan);
    ctx.shadowColor = "#131f602e";
    ctx.shadowBlur = 43;
    ctx.shadowOffsetY = 18;
    box(-206, -201, 412, 402, 24, fill);
    ctx.restore();
  }
  function icon(index, reveal) {
    ctx.save();
    ctx.translate(132, -130);
    ctx.rotate((1 - reveal) * 0.4);
    const color = [blue, "#c6471b", green][index];
    dot(0, 0, 32, ["#e6ebff", "#ffeadf", "#d6f7e7"][index]);
    if (index === 0) {
      for (const [i, x] of [-13, 0, 13].entries()) {
        path(
          [
            [x, -13],
            [x, 13],
          ],
          color,
          3,
        );
        dot(x, (i === 1 ? 7 : -7) * reveal, 5, color);
      }
    } else if (index === 1) {
      ctx.beginPath();
      ctx.arc(-3, -3, 11, 0, Math.PI * 2);
      ctx.lineWidth = 4;
      ctx.strokeStyle = color;
      ctx.stroke();
      path(
        [
          [5, 5],
          [15, 15],
        ],
        color,
        4,
      );
    } else {
      ctx.beginPath();
      ctx.moveTo(-14, 0);
      ctx.lineTo(-4, 10);
      ctx.lineTo(15, -10);
      ctx.setLineDash([42, 42]);
      ctx.lineDashOffset = (1 - reveal) * 42;
      ctx.strokeStyle = color;
      ctx.lineWidth = 5;
      ctx.stroke();
    }
    ctx.restore();
  }

  function card(index, t, local) {
    const slide = copy.slides[index];
    const starter = 1 - ease(t / 1.1);
    const outgoing = index < 2 ? ease((local - 3.55) / 0.45) : 0;
    const entering = index === 0 ? 0 : 1 - ease(local / 0.5);
    const flip = outgoing + entering;
    ctx.save();
    ctx.translate(953 + 5 * Math.sin(t * 1.3), 348 + 6 * Math.cos(t * 1.7));
    ctx.rotate(-0.04 - 0.12 * starter + 0.035 * Math.sin(t * 1.1));
    const zoom = 1 - 0.11 * starter + 0.06 * flip;
    ctx.scale(zoom, zoom);
    shell(48, "#182254", 0, 0.095);
    shell(26, "#3254ee", 2, 0.14);
    // Flip the paper about its vertical axis, swapping copy edge-on.
    ctx.scale(Math.max(0.002, Math.cos((flip * Math.PI) / 2)), 1);
    shell(0, paper, 1, 0);
    box(-204, -199, 408, 398, 23, paper);
    for (let i = 0; i < 3; i++)
      box(-163 + i * 27, -164, 20, 5, 3, i === index ? blue : "#d8def2");
    label(slide.tab, -164, -113, 23, muted, 227);
    icon(index, ease((local - 0.5) / 0.65));
    path(
      [
        [-163, -83],
        [163, -83],
      ],
      "#d9dfec",
      1.5,
    );
    label(slide.content[0], -164, -24, 34, ink, 328);
    const line = slide.content[1];
    const drawLine = () => label(line, -164, 22, 34, ink, 328);
    if (index === 1) {
      ctx.font = `bold 34px ${sans}`;
      const scale = Math.min(1, 328 / ctx.measureText(line).width);
      ctx.font = `bold ${34 * scale}px ${sans}`;
      const x =
        -164 +
        ctx.measureText(line.slice(0, line.indexOf(copy.highlight))).width;
      const width = ctx.measureText(copy.highlight).width + 8;
      const sweep = ease((local - 0.74) / 0.62);
      box(x - 4, 22 - 31 * scale, width * sweep, 39 * scale, 4, "#ffcc75");
    }
    drawLine();
    const note = ease((local - (index === 1 ? 1.24 : 0.54)) / 0.58);
    ctx.globalAlpha = note;
    ctx.translate(0, 14 * (1 - note));
    box(-166, 56, 332, 108, 14, ["#edf1ff", "#fff0df", "#e1f7ef"][index]);
    box(-166, 70, 5, 80, 3, [blue, "#df6338", green][index]);
    for (let i = 0; i < 2; i++)
      label(
        slide.note[i],
        -142,
        101 + i * 30,
        22,
        [blue, "#914012", green][index],
        290,
      );
    ctx.restore();
  }

  function captions(index, local) {
    const slide = copy.slides[index];
    const hide = index === 2 ? 0 : ease((local - 3.54) / 0.46);
    function block(delay, draw) {
      const reveal = ease((local - delay) / 0.48);
      ctx.save();
      ctx.globalAlpha = reveal * (1 - hide);
      ctx.translate(0, 28 * (1 - reveal) - 20 * hide);
      draw();
      ctx.restore();
    }
    const intro = index === 0 ? -0.8 : 0;
    block(intro, () => {
      label(slide.title[0], 72, 306, 103, ink, 560);
    });
    block(intro + 0.12, () => {
      label(slide.title[1], 72, 409, 101, blue, 563, serif, "italic");
    });
    block(intro + 0.29, () => {
      for (let i = 0; i < 2; i++)
        label(
          slide.body[i],
          78,
          488 + i * 39,
          30,
          "#36425b",
          510,
          sans,
          "normal",
        );
    });
  }

  window.drawLaunch = (frame) => {
    const t = frame / fps;
    const index = Math.min(2, Math.floor(t / 4));
    const local = t - index * 4;
    background(t);
    captions(index, local);
    card(index, t, local);
    label(`${two(index + 1)} / 03`, 78, 655, 16, ink, 95, mono);
    for (let i = 0; i < 3; i++) {
      box(187 + i * 118, 647, 106, 4, 2, "#d1d7e2");
      const width = 106 * clamp((t + 1 / fps) / 4 - i);
      if (width) box(187 + i * 118, 647, width, 4, 2, blue);
    }
    return canvas.toDataURL("image/png");
  };
}
