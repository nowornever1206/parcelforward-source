"use client";

import { useEffect, useRef } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import {
  BoxGeometry, CanvasTexture, DirectionalLight, EdgesGeometry, Group, HemisphereLight, LineBasicMaterial, LineSegments,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, SRGBColorSpace, Scene, WebGLRenderer,
} from "three";

export type SceneState = "loading" | "ready" | "failed";

// The pile, bottom layer first: centre x/z on the floor, size w/h/d, the y it rests at and a small turn. Hand-placed so every box sits on the ones below (owner's references 13/12/2026).
const PILE: [x: number, z: number, w: number, h: number, d: number, y: number, turn: number][] = [
  [-1.3, 0, 2.2, 1.4, 1.8, 0, 0],
  [0.9, 0.1, 1.8, 1.2, 1.6, 0, 0.04],
  [2.6, 0.3, 1.4, 1.0, 1.4, 0, 0.15],
  [-0.2, 1.7, 1.6, 0.9, 1.2, 0, -0.1],
  [1.6, 1.6, 1.2, 0.8, 1.0, 0, 0.2],
  [-2.9, 0.9, 1.3, 1.1, 1.2, 0, 0.25],
  [-1.2, -0.1, 1.6, 1.1, 1.5, 1.4, 0.08],
  [0.8, 0, 1.4, 1.0, 1.3, 1.2, -0.12],
  [2.5, 0.3, 1.0, 0.7, 0.9, 1.0, 0.3],
  [-0.2, 1.6, 0.9, 0.6, 0.8, 0.9, -0.2],
  [-1.1, -0.1, 1.2, 0.9, 1.1, 2.5, 0.2],
  [0.8, 0, 0.9, 0.6, 0.8, 2.2, -0.25],
  [-1.1, -0.1, 0.8, 0.6, 0.7, 3.4, 0.4],
];

function paint(size: number, draw: (g: CanvasRenderingContext2D) => void) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  if (g) draw(g);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** The hero pile of parcels: cardboard boxes dropped in one by one, turning a little with the
 *  pointer and the scroll. Loaded lazily by HeroStage, so three.js and GSAP stay out of the first bundle. */
export default function ParcelScene({ onState }: { onState: (s: SceneState) => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch {
      onState("failed"); // no WebGL: HeroStage keeps the SVG pile
      return;
    }
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

    const trash: { dispose(): void }[] = [];
    const keep = <T extends { dispose(): void }>(x: T) => (trash.push(x), x);

    const scene = new Scene();
    const camera = new PerspectiveCamera(30, 1, 0.1, 60);
    scene.add(new HemisphereLight(0xffffff, 0x9a958c, 1.9));
    const key = new DirectionalLight(0xfff4e6, 2.4);
    key.position.set(5, 8, 6);
    scene.add(key);

    // Cardboard: kraft paper, a paper-tape band, a white label and handling marks, painted here (no image files).
    const card = (seed: number) => keep(new MeshStandardMaterial({
      roughness: 0.92,
      map: keep(paint(256, (g) => {
        g.fillStyle = ["#c9a26c", "#c39a63", "#cfa972"][seed % 3];
        g.fillRect(0, 0, 256, 256);
        for (let i = 0; i < 900; i++) { // paper fibre
          g.fillStyle = `rgba(${i % 2 ? 90 : 255},${i % 2 ? 60 : 240},${i % 2 ? 20 : 200},0.05)`;
          g.fillRect((i * 97 + seed * 31) % 256, (i * 57 + seed * 13) % 256, 14, 1);
        }
        g.fillStyle = "rgba(226,203,160,0.75)"; // tape
        g.fillRect(104, 0, 48, 256);
        g.fillStyle = "#f6f4ee"; // label with a red bar and text lines
        g.fillRect(168, 168, 70, 44);
        g.fillStyle = "#c8342c";
        g.fillRect(168, 168, 70, 9);
        g.fillStyle = "#3a3a3a";
        g.fillRect(174, 184, 44, 4);
        g.fillRect(174, 194, 30, 4);
        g.strokeStyle = g.fillStyle = "#2b241a"; // "this way up" arrows and a round mark
        g.lineWidth = 3;
        for (const x of [26, 50]) { g.beginPath(); g.moveTo(x, 214); g.lineTo(x, 186); g.moveTo(x - 7, 194); g.lineTo(x, 184); g.lineTo(x + 7, 194); g.stroke(); }
        g.beginPath(); g.arc(44, 54, 15, 0, Math.PI * 2); g.stroke();
        g.font = "bold 18px sans-serif";
        g.fillText("ABCDEFGH"[seed % 8], 38, 61);
      })),
    }));
    const looks = [card(0), card(1), card(2), card(3), card(4)];
    const edge = keep(new LineBasicMaterial({ color: 0x8f6f43 }));
    const pile = new Group();
    const boxes = PILE.map(([x, z, w, h, d, y, turn], i) => {
      const g = new Group();
      const geo = keep(new BoxGeometry(w, h, d));
      g.add(new Mesh(geo, looks[i % looks.length]), new LineSegments(keep(new EdgesGeometry(geo)), edge));
      g.position.set(x, y + h / 2, z);
      g.rotation.y = turn;
      pile.add(g);
      return g;
    });
    pile.position.set(0, -1.9, 0);
    scene.add(pile);

    const shadowMat = keep(new MeshBasicMaterial({
      transparent: true, depthWrite: false,
      map: keep(paint(128, (g) => {
        const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
        r.addColorStop(0, "rgba(0,0,0,0.45)");
        r.addColorStop(1, "rgba(0,0,0,0)");
        g.fillStyle = r;
        g.fillRect(0, 0, 128, 128);
      })),
    }));
    const shadow = new Mesh(keep(new PlaneGeometry(11, 8)), shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.01;
    pile.add(shadow);

    const pointer = { x: 0 };
    let eased = 0;
    const scroll = { rot: 0 };
    let time = 0;
    let raf = 0;
    let last = 0;
    let onScreen = true;

    const draw = () => {
      eased += (pointer.x - eased) * 0.05;
      pile.rotation.y = -0.45 + Math.sin(time * 0.3) * 0.08 + eased * 0.18 + scroll.rot;
      renderer.render(scene, camera);
    };
    const frame = (now: number) => {
      time += Math.min((now - last) / 1000, 0.05); // clamp so a pause never becomes a jump
      last = now;
      draw();
      raf = requestAnimationFrame(frame);
    };
    const sync = () => {
      cancelAnimationFrame(raf);
      raf = 0;
      if (reduced) draw();
      else if (onScreen && !document.hidden) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };

    const resize = new ResizeObserver(() => {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      const far = camera.aspect < 1 ? 13 / camera.aspect : camera.aspect > 1.5 ? 12.5 : 11.5; // a narrow frame steps back so the pile still fits
      camera.position.set(far * 0.42, far * 0.3, far);
      camera.lookAt(0, -0.2, 0);
      // On a wide hero the canvas covers the whole section (no visible canvas edge on the backdrop) and the
      // picture is shifted right, leaving the left half to the words.
      if (camera.aspect > 1.5) camera.setViewOffset(w, h, -w * 0.14, -h * 0.07, w, h);
      else camera.clearViewOffset();
      camera.updateProjectionMatrix();
      if (!raf) draw();
    });
    resize.observe(host);
    const seen = new IntersectionObserver(([e]) => {
      onScreen = e.isIntersecting;
      sync();
    });
    seen.observe(host);

    const onMove = (e: PointerEvent) => { pointer.x = (e.clientX / window.innerWidth) * 2 - 1; };
    const onLost = (e: Event) => {
      e.preventDefault();
      onState("failed");
    };
    canvas.addEventListener("webglcontextlost", onLost);
    document.addEventListener("visibilitychange", sync);

    let ctx: gsap.Context | undefined;
    if (!reduced) {
      window.addEventListener("pointermove", onMove, { passive: true });
      gsap.registerPlugin(ScrollTrigger);
      ctx = gsap.context(() => {
        // The boxes drop onto the pile one by one, bottom layer first.
        boxes.forEach((b, i) => gsap.from(b.position, { y: b.position.y + 9, duration: 0.9, delay: 0.15 + i * 0.07, ease: "bounce.out" }));
        gsap.from(shadowMat, { opacity: 0, duration: 1.2 });
        gsap.to(scroll, { rot: 0.7, ease: "none", scrollTrigger: { trigger: host, start: 0, end: "bottom top", scrub: 0.6 } });
        // The process line draws itself as the reader scrolls, and each stop comes in when the line reaches it.
        gsap.fromTo(".lp-line-fill", { scaleY: 0 }, { scaleY: 1, ease: "none", scrollTrigger: { trigger: ".lp-steps", start: "top 70%", end: "bottom 60%", scrub: 0.4 } });
        gsap.utils.toArray<HTMLElement>(".lp-step").forEach((el) => {
          gsap.from(el, { x: 36, opacity: 0, duration: 0.6, ease: "power3.out", scrollTrigger: { trigger: el, start: "top 72%" } });
        });
        // Sections further down rise into view as they are reached.
        gsap.utils.toArray<HTMLElement>(".lp-reveal").forEach((el) => {
          gsap.from(el, { y: 40, opacity: 0, duration: 0.8, ease: "power3.out", scrollTrigger: { trigger: el, start: "top 88%" } });
        });
      });
    }

    sync();
    onState("ready");

    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      seen.disconnect();
      window.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("webglcontextlost", onLost);
      document.removeEventListener("visibilitychange", sync);
      ctx?.revert();
      trash.forEach((x) => x.dispose());
      renderer.dispose();
    };
  }, [onState]);

  return (
    <div ref={hostRef} className="lp-scene">
      <canvas ref={canvasRef} aria-hidden="true" />
    </div>
  );
}
