"use client";

import { motion, useAnimation } from "framer-motion";
import { useEffect } from "react";
import type { Scene } from "@markdown-video/core";
import { encode } from "uqr";
import { cn } from "../cn.js";

/** Blank modules that scanners need around a code. */
const QUIET_ZONE = 4;

/** The code as one SVG path, or null when the text does not fit in a QR code. */
function encodeQr(text: string) {
  try {
    const { data, size } = encode(text, { ecc: "M", border: QUIET_ZONE });
    const path = data
      .flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])))
      .join("");
    return { path, size };
  } catch {
    return null;
  }
}

export function QRScene({
  scene,
  sceneTime,
}: {
  scene: Scene;
  sceneTime?: number;
}) {
  const qr = scene.qr;
  const controls = useAnimation();
  const qrControls = useAnimation();
  const labelControls = useAnimation();

  useEffect(() => {
    if (sceneTime !== undefined) {
      // Main container
      const progress = Math.min(sceneTime / 0.5, 1);
      controls.set({ opacity: progress, scale: 0.8 + 0.2 * progress });

      // QR rotation
      const qrProgress = Math.min(Math.max(0, (sceneTime - 0.2) / 0.5), 1);
      qrControls.set({ rotateY: 90 * (1 - qrProgress) });

      // Label
      const labelProgress = Math.min(Math.max(0, (sceneTime - 0.4) / 0.3), 1);
      labelControls.set({
        opacity: labelProgress,
        y: 10 * (1 - labelProgress),
      });
    } else {
      controls.start({ opacity: 1, scale: 1 });
      qrControls.start({ rotateY: 0 });
      labelControls.start({ opacity: 1, y: 0 });
    }
  }, [sceneTime, controls, qrControls, labelControls]);

  if (!qr) return null;

  const size = qr.size || 200;
  const color = qr.color || "#000000";
  const code = encodeQr(qr.url);
  const hasPanel = qr.bgColor !== "transparent";

  return (
    <motion.div
      className="flex flex-col items-center justify-center h-full gap-4"
      initial={{ opacity: 0, scale: 0.8 }}
      animate={controls}
      exit={{ opacity: 0, scale: 0.8 }}
      transition={{ type: "spring", stiffness: 200, damping: 20 }}
    >
      <motion.div
        className={cn("rounded-xl", hasPanel && "shadow-xl")}
        style={{ backgroundColor: hasPanel ? qr.bgColor || "#ffffff" : undefined }}
        initial={{ rotateY: 90 }}
        animate={qrControls}
        transition={{ delay: 0.2, duration: 0.5 }}
      >
        {code ? (
          <svg
            width={size}
            height={size}
            viewBox={`0 0 ${code.size} ${code.size}`}
            shapeRendering="crispEdges"
            role="img"
            aria-label={`QR code for ${qr.url}`}
          >
            <path d={code.path} fill={color} />
          </svg>
        ) : (
          <p style={{ color, width: size }} className="text-center text-sm">
            This text is too long for a QR code
          </p>
        )}
      </motion.div>
      {qr.label && (
        <motion.p
          className="text-white text-lg font-medium"
          initial={{ opacity: 0, y: 10 }}
          animate={labelControls}
          transition={{ delay: 0.4 }}
        >
          {qr.label}
        </motion.p>
      )}
    </motion.div>
  );
}
