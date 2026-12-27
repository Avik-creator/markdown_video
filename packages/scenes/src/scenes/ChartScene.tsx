"use client";

import { motion, useAnimation } from "framer-motion";
import { useEffect } from "react";
import type { ChartDataItem, Scene } from "@markdown-video/core";

const LINE_WIDTH = 480;
const LINE_HEIGHT = 200;
const LINE_MARGIN = { top: 28, right: 32, bottom: 32, left: 32 };
const LINE_DRAW_SECONDS = 0.8;
const LABEL_CHAR_WIDTH = 7;

/** True when every label has room below its point; otherwise the legend names them. */
function lineLabelsFit(data: ChartDataItem[]) {
  const plotWidth = LINE_WIDTH - LINE_MARGIN.left - LINE_MARGIN.right;
  const spacing = data.length > 1 ? plotWidth / (data.length - 1) : LINE_WIDTH;
  const edgeRoom = data.length > 1 ? LINE_MARGIN.left * 2 : LINE_WIDTH;
  const room = Math.min(spacing, edgeRoom);
  return data.every((item) => item.label.length * LABEL_CHAR_WIDTH <= room);
}

function LineChart({
  data,
  color,
  sceneTime,
}: {
  data: ChartDataItem[];
  color: string;
  sceneTime?: number;
}) {
  const progress =
    sceneTime === undefined ? 1 : Math.min(Math.max(sceneTime / LINE_DRAW_SECONDS, 0), 1);
  const values = data.map((item) => item.value);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const range = high - low || 1;
  const plotWidth = LINE_WIDTH - LINE_MARGIN.left - LINE_MARGIN.right;
  const plotHeight = LINE_HEIGHT - LINE_MARGIN.top - LINE_MARGIN.bottom;
  const yOf = (value: number) => LINE_MARGIN.top + ((high - value) / range) * plotHeight;
  const points = data.map((item, index) => {
    const position = data.length > 1 ? index / (data.length - 1) : 0.5;
    return { item, position, x: LINE_MARGIN.left + position * plotWidth, y: yOf(item.value) };
  });
  const lineColor = data.find((item) => item.color)?.color ?? color;

  return (
    <svg viewBox={`0 0 ${LINE_WIDTH} ${LINE_HEIGHT}`} className="w-full">
      <line
        x1={LINE_MARGIN.left}
        x2={LINE_WIDTH - LINE_MARGIN.right}
        y1={yOf(0)}
        y2={yOf(0)}
        stroke="rgba(255,255,255,0.15)"
      />
      {points.length > 1 && (
        <polyline
          points={points.map(({ x, y }) => `${x},${y}`).join(" ")}
          fill="none"
          stroke={lineColor}
          strokeWidth={3}
          strokeLinejoin="round"
          pathLength={1}
          strokeDasharray={1}
          strokeDashoffset={1 - progress}
        />
      )}
      {points.map(({ item, position, x, y }, index) => (
        <g key={index} opacity={points.length === 1 || progress >= position ? 1 : 0}>
          <circle cx={x} cy={y} r={5} fill={item.color ?? lineColor} />
          <text x={x} y={y - 12} fill="#ffffff" fontSize={12} textAnchor="middle">
            {item.value}
          </text>
        </g>
      ))}
      {lineLabelsFit(data) && points.map(({ item, x }, index) => (
        <text
          key={index}
          x={x}
          y={LINE_HEIGHT - 8}
          fill="#9ca3af"
          fontSize={12}
          textAnchor="middle"
        >
          {item.label}
        </text>
      ))}
    </svg>
  );
}

export function ChartScene({
  scene,
  sceneTime,
}: {
  scene: Scene;
  sceneTime?: number;
}) {
  const chart = scene.chart;
  const controls = useAnimation();

  useEffect(() => {
    if (sceneTime !== undefined) {
      const duration = 0.5;
      const progress = Math.min(sceneTime / duration, 1);
      controls.set({ opacity: progress });
    } else {
      controls.start({ opacity: 1 });
    }
  }, [sceneTime, controls]);

  if (!chart) return null;

  const maxValue = Math.max(...chart.data.map((d) => d.value));
  const safeMaxValue = maxValue > 0 ? maxValue : 1;
  const chartTotal = chart.data.reduce((sum, d) => sum + d.value, 0);
  const colors = [
    "#3b82f6",
    "#22c55e",
    "#f59e0b",
    "#ef4444",
    "#8b5cf6",
    "#ec4899",
    "#06b6d4",
    "#f97316",
  ];

  return (
    <motion.div
      className="flex items-center justify-center h-full p-8"
      initial={{ opacity: 0 }}
      animate={sceneTime !== undefined ? controls : { opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      <div className="bg-[#1a1a24] rounded-xl p-6 w-full max-w-2xl shadow-2xl border border-white/10">
        {chart.title && (
          <h3 className="text-lg font-semibold text-white mb-6 text-center">
            {chart.title}
          </h3>
        )}

        {chart.type === "bar" && (
          <div className="space-y-4">
            {chart.data.map((item, index) => (
              <div key={index} className="flex items-center gap-4">
                <span className="text-gray-300 w-24 text-sm truncate">
                  {item.label}
                </span>
                <div className="flex-1 h-8 bg-[#0f0f14] rounded-lg overflow-hidden">
                  <motion.div
                    className="h-full rounded-lg flex items-center justify-end pr-2"
                    style={{
                      backgroundColor:
                        item.color || colors[index % colors.length],
                    }}
                    initial={{ width: 0 }}
                    animate={
                      sceneTime !== undefined
                        ? {
                            width: `${
                              Math.min(
                                1,
                                Math.max(0, (sceneTime - index * 0.1) / 0.8)
                              ) *
                              (item.value / safeMaxValue) *
                              100
                            }%`,
                          }
                        : {
                            width: `${(item.value / safeMaxValue) * 100}%`,
                          }
                    }
                    transition={
                      sceneTime !== undefined
                        ? { duration: 0 }
                        : { duration: 0.8, delay: index * 0.1, ease: "easeOut" }
                    }
                  >
                    <span className="text-white text-sm font-medium">
                      {item.value}
                    </span>
                  </motion.div>
                </div>
              </div>
            ))}
          </div>
        )}

        {chart.type === "line" && (
          <LineChart
            data={chart.data}
            color={colors[0]}
            sceneTime={chart.animate === false ? undefined : sceneTime}
          />
        )}

        {(chart.type === "pie" || chart.type === "donut") && (
          <div className="flex items-center justify-center">
            <svg viewBox="0 0 100 100" className="w-64 h-64">
              {chart.data.map((item, index) => {
                if (chartTotal <= 0 || item.value <= 0) return null;

                const startAngle = chart.data
                  .slice(0, index)
                  .reduce(
                    (sum, d) =>
                      sum + (Math.max(0, d.value) / chartTotal) * 360,
                    0
                  );
                // A full circle would start and end at the same point, which
                // SVG arcs draw as nothing.
                const angle = Math.min((item.value / chartTotal) * 360, 359.99);

                const x1 =
                  50 + 40 * Math.cos((Math.PI * (startAngle - 90)) / 180);
                const y1 =
                  50 + 40 * Math.sin((Math.PI * (startAngle - 90)) / 180);
                const x2 =
                  50 +
                  40 * Math.cos((Math.PI * (startAngle + angle - 90)) / 180);
                const y2 =
                  50 +
                  40 * Math.sin((Math.PI * (startAngle + angle - 90)) / 180);
                const largeArc = angle > 180 ? 1 : 0;

                return (
                  <motion.path
                    key={index}
                    d={
                      chart.type === "donut"
                        ? `M ${x1} ${y1} A 40 40 0 ${largeArc} 1 ${x2} ${y2}`
                        : `M 50 50 L ${x1} ${y1} A 40 40 0 ${largeArc} 1 ${x2} ${y2} Z`
                    }
                    fill={
                      chart.type === "donut"
                        ? "none"
                        : item.color || colors[index % colors.length]
                    }
                    stroke={item.color || colors[index % colors.length]}
                    strokeWidth={chart.type === "donut" ? 12 : 0}
                    initial={{ pathLength: 0, opacity: 0 }}
                    animate={
                      sceneTime !== undefined
                        ? {
                            pathLength: Math.min(
                              1,
                              Math.max(0, (sceneTime - index * 0.15) / 0.5)
                            ),
                            opacity: sceneTime >= index * 0.15 ? 1 : 0,
                          }
                        : {
                            pathLength: 1,
                            opacity: 1,
                          }
                    }
                    transition={
                      sceneTime !== undefined
                        ? { duration: 0 }
                        : { duration: 0.5, delay: index * 0.15 }
                    }
                  />
                );
              })}
            </svg>
          </div>
        )}

        {/* Legend; line charts label their points instead when there is room */}
        {(chart.type !== "line" || !lineLabelsFit(chart.data)) && <div className="flex flex-wrap justify-center gap-4 mt-6">
          {chart.data.map((item, index) => (
            <div key={index} className="flex items-center gap-2">
              <div
                className="w-3 h-3 rounded-full"
                style={{
                  backgroundColor: item.color || colors[index % colors.length],
                }}
              />
              <span className="text-gray-400 text-sm">{item.label}</span>
            </div>
          ))}
        </div>}
      </div>
    </motion.div>
  );
}
