"use client";

import { useRef, useEffect, useState, useCallback } from "react";
import * as d3 from "d3";

type Holder = {
  owner: string;
  amount: string;
  percentage: number;
};

type BubbleChartProps = {
  holders: Holder[];
};

export default function BubbleChart({ holders }: BubbleChartProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });

  // Track container size with ResizeObserver
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          setDimensions({ width, height });
        }
      }
    });

    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const renderChart = useCallback(() => {
    if (!svgRef.current || dimensions.width === 0 || dimensions.height === 0)
      return;
    if (holders.length === 0) return;

    const { width, height } = dimensions;

    // Clear previous render
    const svgEl = d3.select(svgRef.current);
    svgEl.selectAll("*").remove();

    const svg = svgEl
      .attr("width", width)
      .attr("height", height)
      .attr("viewBox", `0 0 ${width} ${height}`);

    // Container group for zoom/pan
    const g = svg.append("g");

    // D3 zoom behavior
    const zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.5, 8])
      .on("zoom", (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
        g.attr("transform", event.transform.toString());
      });

    svg.call(zoom);

    // SVG filter for neon glow
    const defs = svg.append("defs");
    const filter = defs.append("filter").attr("id", "neon-glow");
    filter
      .append("feGaussianBlur")
      .attr("stdDeviation", "3")
      .attr("result", "blur");
    const merge = filter.append("feMerge");
    merge.append("feMergeNode").attr("in", "blur");
    merge.append("feMergeNode").attr("in", "SourceGraphic");

    // Build hierarchy for d3.pack
    const hierarchyData = { children: holders };
    const root = d3
      .hierarchy(hierarchyData)
      .sum((d: unknown) => {
        const holder = d as Holder;
        return holder.percentage || 0;
      });

    const pack = d3
      .pack()
      .size([width, height])
      .padding(4);

    const packedData = pack(root as d3.HierarchyNode<unknown>);

    // Color scale: larger holders -> cyan, smaller -> purple
    const maxPct = d3.max(holders, (h) => h.percentage) || 100;
    const colorScale = d3
      .scaleLinear<string>()
      .domain([0, maxPct])
      .range(["#a855f7", "#22d3ee"]);

    // Draw bubbles inside the zoomable group
    const leaves = packedData.leaves();

    const nodes = g
      .selectAll("g.bubble")
      .data(leaves)
      .enter()
      .append("g")
      .attr("class", "bubble")
      .attr(
        "transform",
        (d: d3.HierarchyCircularNode<unknown>) =>
          `translate(${d.x},${d.y})`,
      );

    // Circles
    nodes
      .append("circle")
      .attr("r", (d: d3.HierarchyCircularNode<unknown>) => d.r)
      .attr("fill", (d: d3.HierarchyCircularNode<unknown>) =>
        colorScale((d.data as Holder).percentage),
      )
      .attr("fill-opacity", 0.2)
      .attr("stroke", (d: d3.HierarchyCircularNode<unknown>) =>
        colorScale((d.data as Holder).percentage),
      )
      .attr("stroke-width", 1.5)
      .attr("filter", "url(#neon-glow)")
      .style("cursor", "pointer")
      .on("mouseover", function () {
        d3.select(this).attr("fill-opacity", 0.4).attr("stroke-width", 2.5);
      })
      .on("mouseout", function () {
        d3.select(this).attr("fill-opacity", 0.2).attr("stroke-width", 1.5);
      });

    // Click on bubble group opens Solscan
    nodes.on("click", (event: MouseEvent, d: d3.HierarchyCircularNode<unknown>) => {
      // Ignore clicks that are part of a drag/pan gesture
      if (event.defaultPrevented) return;
      const addr = (d.data as Holder).owner;
      window.open(`https://solscan.io/account/${addr}`, "_blank");
    });

    // Address label (only if bubble large enough)
    nodes
      .filter((d: d3.HierarchyCircularNode<unknown>) => d.r > 22)
      .append("text")
      .attr("text-anchor", "middle")
      .attr("dy", "-0.3em")
      .attr("fill", "#22d3ee")
      .attr("font-size", (d: d3.HierarchyCircularNode<unknown>) =>
        Math.max(8, Math.min(d.r / 4, 13)),
      )
      .attr("font-family", "monospace")
      .attr("pointer-events", "none")
      .text((d: d3.HierarchyCircularNode<unknown>) => {
        const addr = (d.data as Holder).owner;
        return `${addr.slice(0, 4)}...${addr.slice(-4)}`;
      });

    // Percentage label
    nodes
      .filter((d: d3.HierarchyCircularNode<unknown>) => d.r > 16)
      .append("text")
      .attr("text-anchor", "middle")
      .attr("dy", "1em")
      .attr("fill", "#ec4899")
      .attr("font-size", (d: d3.HierarchyCircularNode<unknown>) =>
        Math.max(7, Math.min(d.r / 4, 11)),
      )
      .attr("font-family", "monospace")
      .attr("pointer-events", "none")
      .text(
        (d: d3.HierarchyCircularNode<unknown>) =>
          `${(d.data as Holder).percentage.toFixed(2)}%`,
      );

    // Tooltip for all bubbles
    nodes.append("title").text((d: d3.HierarchyCircularNode<unknown>) => {
      const h = d.data as Holder;
      return `${h.owner}\n${h.percentage.toFixed(2)}%`;
    });
  }, [holders, dimensions]);

  useEffect(() => {
    renderChart();
  }, [renderChart]);

  return (
    <div
      ref={containerRef}
      className="w-full min-h-[250px]"
      style={{ height: "100%" }}
    >
      <svg
        ref={svgRef}
        style={{ display: "block", width: "100%", height: "100%", cursor: "grab" }}
      />
    </div>
  );
}
