import React, { useEffect, useRef } from 'react';
import * as d3 from 'd3';
import type { DifficultyLevel } from '../types/study';

export interface RadarAxisItem {
  id: string;
  label: string;
  masteryScore: number;
  attempts: number;
  correctCount: number;
  difficultyLevel: DifficultyLevel;
  subtitle?: string;
  isCurrent?: boolean;
}

interface MasteryRadarChartProps {
  items: RadarAxisItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  ariaLabel: string;
}

function truncateLabel(text: string, maxLen = 17): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function getTierColor(score: number): string {
  if (score >= 75) return '#059669';
  if (score >= 45) return '#2563EB';
  return '#D97706';
}

const LEVELS = [25, 50, 75, 100] as const;

export const MasteryRadarChart: React.FC<MasteryRadarChartProps> = ({
  items,
  selectedId,
  onSelect,
  ariaLabel,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const width = 500;
    const height = 360;
    const cx = width / 2;
    const cy = height / 2;
    const radius = 108;
    const labelRadius = radius + 22;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const transitionMs = prefersReducedMotion ? 0 : 280;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const defs = svg.append('defs');
    const areaGradient = defs
      .append('linearGradient')
      .attr('id', 'studymate-radar-fill')
      .attr('x1', '0%')
      .attr('y1', '0%')
      .attr('x2', '100%')
      .attr('y2', '100%');
    areaGradient
      .append('stop')
      .attr('offset', '0%')
      .attr('stop-color', '#2563EB')
      .attr('stop-opacity', 0.24);
    areaGradient
      .append('stop')
      .attr('offset', '100%')
      .attr('stop-color', '#7C3AED')
      .attr('stop-opacity', 0.14);

    const root = svg
      .append('g')
      .attr('transform', `translate(${cx}, ${cy})`);

    const radialScale = d3.scaleLinear().domain([0, 100]).range([0, radius]);
    const count = items.length;
    const angleSlice = count > 0 ? (Math.PI * 2) / count : Math.PI / 2;

    // 1. Concentric radar levels (25%, 50%, 75%, 100%)
    const gridGroup = root.append('g').attr('class', 'radar-grid');

    LEVELS.forEach((level) => {
      const r = radialScale(level);
      const isBaseline = level === 50;

      if (count >= 3) {
        const ringPoints: Array<[number, number]> = items.map((_, i) => {
          const angle = i * angleSlice - Math.PI / 2;
          return [r * Math.cos(angle), r * Math.sin(angle)];
        });
        const ringLine = d3.line<[number, number]>().curve(d3.curveLinearClosed);
        gridGroup
          .append('path')
          .attr('d', ringLine(ringPoints) || '')
          .attr('fill', level === 100 ? '#F8FAFC' : 'none')
          .attr('fill-opacity', level === 100 ? 0.55 : 0)
          .attr('stroke', isBaseline ? '#94A3B8' : '#E2E8F0')
          .attr('stroke-width', isBaseline ? 1.25 : 1)
          .attr('stroke-dasharray', isBaseline ? '4 3' : 'none');
      } else {
        gridGroup
          .append('circle')
          .attr('r', r)
          .attr('fill', level === 100 ? '#F8FAFC' : 'none')
          .attr('fill-opacity', level === 100 ? 0.55 : 0)
          .attr('stroke', isBaseline ? '#94A3B8' : '#E2E8F0')
          .attr('stroke-width', isBaseline ? 1.25 : 1)
          .attr('stroke-dasharray', isBaseline ? '4 3' : 'none');
      }

      gridGroup
        .append('text')
        .attr('x', 5)
        .attr('y', -r + 3)
        .attr('fill', '#64748B')
        .attr('font-size', '10px')
        .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
        .text(`${level}%`);
    });

    if (count === 0) {
      root
        .append('text')
        .attr('text-anchor', 'middle')
        .attr('y', 4)
        .attr('fill', '#64748B')
        .attr('font-size', '12px')
        .text('Answer a question to populate your radar');
      return;
    }

    // 2. Axis spokes & labels
    const axesGroup = root.append('g').attr('class', 'radar-axes');

    items.forEach((item, i) => {
      const angle = i * angleSlice - Math.PI / 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const x2 = radius * cos;
      const y2 = radius * sin;
      const isSelected = item.id === selectedId;

      axesGroup
        .append('line')
        .attr('x1', 0)
        .attr('y1', 0)
        .attr('x2', x2)
        .attr('y2', y2)
        .attr('stroke', isSelected ? '#7C3AED' : '#CBD5E1')
        .attr('stroke-width', isSelected ? 1.5 : 1);

      const lx = labelRadius * cos;
      const ly = labelRadius * sin;
      let textAnchor: 'start' | 'middle' | 'end' = 'middle';
      if (cos > 0.25) textAnchor = 'start';
      else if (cos < -0.25) textAnchor = 'end';

      const verticalNudge = sin > 0.55 ? 10 : sin < -0.55 ? -4 : 3;

      const labelGroup = axesGroup
        .append('g')
        .attr('transform', `translate(${lx}, ${ly + verticalNudge})`)
        .style('cursor', 'pointer')
        .on('click', () => onSelectRef.current(item.id))
        .on('mouseenter', () => onSelectRef.current(item.id));

      labelGroup
        .append('title')
        .text(`${item.label} — ${item.masteryScore}% mastery`);

      labelGroup
        .append('text')
        .attr('text-anchor', textAnchor)
        .attr('fill', isSelected ? '#1E293B' : '#475569')
        .attr('font-size', '11.5px')
        .attr('font-weight', isSelected || item.isCurrent ? '700' : '600')
        .text(truncateLabel(item.label, 17));

      labelGroup
        .append('text')
        .attr('y', 13)
        .attr('text-anchor', textAnchor)
        .attr('fill', getTierColor(item.masteryScore))
        .attr('font-size', '10.5px')
        .attr('font-weight', '600')
        .attr('font-family', 'ui-monospace, SFMono-Regular, Menlo, monospace')
        .text(`${item.masteryScore}%`);
    });

    // 3. Mastery polygon (3+ axes) or line segment (2 axes)
    const shapeGroup = root.append('g').attr('class', 'radar-shape');

    if (count >= 3) {
      const zeroLine = d3
        .lineRadial<RadarAxisItem>()
        .angle((_, i) => i * angleSlice)
        .radius(() => 0)
        .curve(d3.curveLinearClosed);

      const safeScore = (score: number) =>
        Number.isFinite(score) ? Math.max(4, Math.min(100, score)) : 50;

      const valueLine = d3
        .lineRadial<RadarAxisItem>()
        .angle((_, i) => i * angleSlice)
        .radius((d) => radialScale(safeScore(d.masteryScore)))
        .curve(d3.curveLinearClosed);

      const areaPath = shapeGroup
        .append('path')
        .datum(items)
        .attr('fill', 'url(#studymate-radar-fill)')
        .attr('stroke', '#2563EB')
        .attr('stroke-width', 2)
        .attr('stroke-linejoin', 'round');

      if (transitionMs > 0) {
        areaPath
          .attr('d', zeroLine(items) || '')
          .transition()
          .duration(transitionMs)
          .ease(d3.easeCubicOut)
          .attr('d', valueLine(items) || '');
      } else {
        areaPath.attr('d', valueLine(items) || '');
      }
    } else if (count === 2) {
      const pts = items.map((d, i) => {
        const angle = i * angleSlice - Math.PI / 2;
        const score = Number.isFinite(d.masteryScore)
          ? Math.max(0, Math.min(100, d.masteryScore))
          : 50;
        const r = radialScale(score);
        return [r * Math.cos(angle), r * Math.sin(angle)] as [number, number];
      });
      shapeGroup
        .append('line')
        .attr('x1', pts[0][0])
        .attr('y1', pts[0][1])
        .attr('x2', pts[1][0])
        .attr('y2', pts[1][1])
        .attr('stroke', '#2563EB')
        .attr('stroke-width', 2.5)
        .attr('stroke-linecap', 'round');
    }

    // 4. Interactive data vertices
    const dotsGroup = root.append('g').attr('class', 'radar-points');

    items.forEach((item, i) => {
      const angle = i * angleSlice - Math.PI / 2;
      const safeScore = Number.isFinite(item.masteryScore)
        ? Math.max(4, Math.min(100, item.masteryScore))
        : 50;
      const r = radialScale(safeScore);
      const x = r * Math.cos(angle);
      const y = r * Math.sin(angle);
      const isSelected = item.id === selectedId;
      const color = getTierColor(safeScore);

      const pointGroup = dotsGroup
        .append('g')
        .attr('transform', `translate(${x}, ${y})`)
        .attr('tabindex', 0)
        .attr('role', 'button')
        .attr('aria-label', `${item.label}: ${item.masteryScore}% mastery`)
        .style('cursor', 'pointer')
        .style('outline', 'none')
        .on('click', () => onSelectRef.current(item.id))
        .on('mouseenter', () => onSelectRef.current(item.id))
        .on('focus', () => onSelectRef.current(item.id))
        .on('keydown', (event: KeyboardEvent) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSelectRef.current(item.id);
          }
        });

      pointGroup
        .append('title')
        .text(`${item.label}: ${item.masteryScore}% (${item.correctCount}/${item.attempts} correct)`);

      if (isSelected) {
        pointGroup
          .append('circle')
          .attr('r', 9.5)
          .attr('fill', color)
          .attr('fill-opacity', 0.16)
          .attr('stroke', color)
          .attr('stroke-width', 1.5);
      }

      pointGroup
        .append('circle')
        .attr('r', isSelected ? 5.5 : 4.5)
        .attr('fill', color)
        .attr('stroke', '#FFFFFF')
        .attr('stroke-width', 2);

      // Expanded touch/mouse hit area
      pointGroup
        .append('circle')
        .attr('r', 14)
        .attr('fill', 'transparent');
    });
  }, [items, selectedId]);

  return (
    <div className="w-full">
      <svg
        ref={svgRef}
        viewBox="0 0 500 360"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={ariaLabel}
        className="mx-auto h-auto w-full max-w-[490px] select-none overflow-visible"
      />
      <div className="mt-2 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" aria-hidden="true" />
          <span>Strong (75%+)</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-blue-600" aria-hidden="true" />
          <span>Developing (45–74%)</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-amber-600" aria-hidden="true" />
          <span>Needs Review (&lt;45%)</span>
        </span>
        <span className="text-slate-500">Dashed ring: 50% baseline</span>
      </div>
    </div>
  );
};
