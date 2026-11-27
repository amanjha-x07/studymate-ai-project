import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  detectUnfencedCode,
  extractPlainTextFromHast,
  highlightCodeToHast,
  isCodeLikeLine,
  segmentFencedContent,
  segmentSolveContent,
} from './codeFormatting.ts';
import { CodeBlock } from '../components/CodeBlock.tsx';
import { MathWorkBlock } from '../components/MathExpression.tsx';
import { MarkdownText } from '../components/MarkdownText.tsx';
import { SolveView } from '../components/SolveView.tsx';
import { LEARNING_MODES, SUPPORTED_LANGUAGES, type SolveResponse } from '../types/study.ts';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    failed += 1;
  }
}

function decodePlainFromHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'");
}

interface LanguageSample {
  name: string;
  fenceTag: string;
  expectedNormalizedLang: string;
  subjectHint: string;
  code: string;
  mustContainIdentifiers: string[];
}

const LANGUAGE_SAMPLES: LanguageSample[] = [
  {
    name: 'Python',
    fenceTag: 'python',
    expectedNormalizedLang: 'python',
    subjectHint: 'Python',
    code: [
      'def shortest_path(graph, start_node):',
      '    # Compute distances with Unicode note: π ≈ 3.14 → exact path',
      '    total_weight = 0',
      '    distances = {node: float("inf") for node in graph}',
      '    distances[start_node] = 0',
      '',
      '    for next_node, weight in graph[start_node]:',
      '        if weight >= 0 and total_weight <= 100:',
      '            total_weight += weight',
      '            distances[next_node] = weight',
      '    return total_weight, distances',
    ].join('\n'),
    mustContainIdentifiers: ['shortest_path', 'start_node', 'total_weight', 'next_node'],
  },
  {
    name: 'Java',
    fenceTag: 'java',
    expectedNormalizedLang: 'java',
    subjectHint: 'Java',
    code: [
      'import java.util.*;',
      '',
      'public class GraphSolver {',
      '    /* Multi-line comment with special chars: <> & "quotes" */',
      '    public static void main(String[] args) {',
      '        int total_weight = 0;',
      '        int next_node = 42;',
      '        if (next_node > 0 && total_weight <= 100) {',
      '            total_weight += next_node;',
      '            System.out.println("Total = " + total_weight);',
      '        }',
      '    }',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['GraphSolver', 'total_weight', 'next_node', 'System.out.println'],
  },
  {
    name: 'C',
    fenceTag: 'c',
    expectedNormalizedLang: 'c',
    subjectHint: 'C',
    code: [
      '#include <stdio.h>',
      '',
      'struct Edge { int next_node; int weight; };',
      '',
      'int main(void) {',
      '    struct Edge edge = {2, 15};',
      '    struct Edge *ptr = &edge;',
      '    int total_weight = 0;',
      '    total_weight += ptr->weight;',
      '    printf("node=%d, total=%d\\n", ptr->next_node, total_weight);',
      '    return 0;',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['next_node', 'total_weight', 'ptr->weight', 'printf'],
  },
  {
    name: 'C++',
    fenceTag: 'c++',
    expectedNormalizedLang: 'cpp',
    subjectHint: 'C++',
    code: [
      '#include <iostream>',
      '#include <vector>',
      'using namespace std;',
      '',
      'int main() {',
      '    vector<int> next_node = {1, 2, 3};',
      '    int total_weight = 0;',
      '    for (size_t i = 0; i < next_node.size(); ++i) {',
      '        total_weight += next_node[i];',
      '    }',
      '    cout << "total_weight=" << total_weight << "\\n";',
      '    return 0;',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['next_node', 'total_weight', 'next_node.size()', 'cout'],
  },
  {
    name: 'JavaScript',
    fenceTag: 'javascript',
    expectedNormalizedLang: 'javascript',
    subjectHint: 'JavaScript',
    code: [
      'function accumulateEdges(edge_list) {',
      '  let total_weight = 0;',
      '  for (const { next_node, weight } of edge_list) {',
      '    if (next_node !== null && weight >= 0) {',
      '      total_weight += weight;',
      '      console.log(`Node ${next_node} -> total: ${total_weight}`);',
      '    }',
      '  }',
      '  return total_weight;',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['accumulateEdges', 'edge_list', 'total_weight', 'next_node', 'console.log'],
  },
  {
    name: 'TypeScript',
    fenceTag: 'typescript',
    expectedNormalizedLang: 'typescript',
    subjectHint: 'TypeScript',
    code: [
      'interface GraphEdge {',
      '  next_node: number;',
      '  edge_weight: number;',
      '}',
      '',
      'export const sumWeights = (edges: GraphEdge[]): number => {',
      '  const total_weight = edges.reduce((acc, e) => acc + e.edge_weight, 0);',
      '  console.log("total_weight:", total_weight);',
      '  return total_weight;',
      '};',
    ].join('\n'),
    mustContainIdentifiers: ['GraphEdge', 'next_node', 'edge_weight', 'total_weight', 'console.log'],
  },
  {
    name: 'SQL',
    fenceTag: 'sql',
    expectedNormalizedLang: 'sql',
    subjectHint: 'SQL',
    code: [
      '-- Sum weights per starting node',
      'SELECT start_node, next_node, SUM(edge_weight) AS total_weight',
      'FROM graph_edges',
      'WHERE edge_weight >= 0 AND next_node IS NOT NULL',
      'GROUP BY start_node, next_node;',
    ].join('\n'),
    mustContainIdentifiers: ['start_node', 'next_node', 'edge_weight', 'total_weight'],
  },
  {
    name: 'HTML',
    fenceTag: 'html',
    expectedNormalizedLang: 'xml',
    subjectHint: 'HTML',
    code: [
      '<!DOCTYPE html>',
      '<html lang="en">',
      '  <body>',
      '    <div class="node_card" data-next="next_node">',
      '      <span>Total weight: 42</span>',
      '    </div>',
      '  </body>',
      '</html>',
    ].join('\n'),
    mustContainIdentifiers: ['node_card', 'next_node'],
  },
  {
    name: 'CSS',
    fenceTag: 'css',
    expectedNormalizedLang: 'css',
    subjectHint: 'CSS',
    code: [
      '.node_card {',
      '  display: flex;',
      '  gap: 0.75rem;',
      '  width: calc(100% - 2rem);',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['node_card', 'display', 'calc'],
  },
  {
    name: 'Bash',
    fenceTag: 'bash',
    expectedNormalizedLang: 'bash',
    subjectHint: 'Bash',
    code: [
      '#!/bin/bash',
      'total_weight=0',
      'for next_node in 10 20 30; do',
      '  total_weight=$((total_weight + next_node))',
      'done',
      'echo "total_weight=$total_weight"',
    ].join('\n'),
    mustContainIdentifiers: ['total_weight', 'next_node'],
  },
  {
    name: 'C#',
    fenceTag: 'c#',
    expectedNormalizedLang: 'csharp',
    subjectHint: 'C#',
    code: [
      'using System;',
      '',
      'public class Program {',
      '    public static void Main() {',
      '        int total_weight = 15;',
      '        Console.WriteLine($"Weight: {total_weight}");',
      '    }',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['total_weight', 'Console.WriteLine'],
  },
  {
    name: 'Go',
    fenceTag: 'go',
    expectedNormalizedLang: 'go',
    subjectHint: 'Go',
    code: [
      'package main',
      'import "fmt"',
      '',
      'func main() {',
      '    total_weight := 0',
      '    next_node := 5',
      '    fmt.Println(total_weight + next_node)',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['total_weight', 'next_node', 'fmt.Println'],
  },
  {
    name: 'Rust',
    fenceTag: 'rust',
    expectedNormalizedLang: 'rust',
    subjectHint: 'Rust',
    code: [
      'fn main() {',
      '    let mut total_weight: i32 = 0;',
      '    let next_node = 7;',
      '    total_weight += next_node;',
      '    println!("total_weight = {}", total_weight);',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['total_weight', 'next_node', 'println!'],
  },
  {
    name: 'PHP',
    fenceTag: 'php',
    expectedNormalizedLang: 'php',
    subjectHint: 'PHP',
    code: [
      '<?php',
      '$total_weight = 0;',
      '$next_node = 12;',
      'echo $total_weight + $next_node;',
    ].join('\n'),
    mustContainIdentifiers: ['$total_weight', '$next_node'],
  },
  {
    name: 'Ruby',
    fenceTag: 'ruby',
    expectedNormalizedLang: 'ruby',
    subjectHint: 'Ruby',
    code: [
      'def add_weight(total_weight, next_node)',
      '  puts "#{total_weight} -> #{next_node}"',
      '  total_weight + next_node',
      'end',
    ].join('\n'),
    mustContainIdentifiers: ['add_weight', 'total_weight', 'next_node'],
  },
  {
    name: 'Kotlin',
    fenceTag: 'kotlin',
    expectedNormalizedLang: 'kotlin',
    subjectHint: 'Kotlin',
    code: [
      'fun main() {',
      '    var total_weight = 0',
      '    val next_node = 8',
      '    total_weight += next_node',
      '    println("Total: $total_weight")',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['total_weight', 'next_node', 'println'],
  },
  {
    name: 'Swift',
    fenceTag: 'swift',
    expectedNormalizedLang: 'swift',
    subjectHint: 'Swift',
    code: [
      'func computeWeight(next_node: Int) -> Int {',
      '    let total_weight = next_node * 2',
      '    return total_weight',
      '}',
    ].join('\n'),
    mustContainIdentifiers: ['computeWeight', 'next_node', 'total_weight'],
  },
];

runTest('Fenced code parsing & lowlight highlighting preserve 100% exact characters across 17 languages', () => {
  for (const sample of LANGUAGE_SAMPLES) {
    const fenced = `Before explanation.\n\n\`\`\`${sample.fenceTag}\n${sample.code}\n\`\`\`\n\nAfter explanation.`;
    const segments = segmentFencedContent(fenced);
    assert.equal(segments.length, 3, `${sample.name}: expected 3 segments`);
    assert.equal(segments[1].type, 'code', `${sample.name}: middle segment should be code`);
    assert.equal(
      segments[1].language,
      sample.expectedNormalizedLang,
      `${sample.name}: language normalization mismatch`
    );
    assert.equal(
      segments[1].content,
      sample.code,
      `${sample.name}: code content altered during fence extraction`
    );

    const { tree } = highlightCodeToHast(segments[1].content, segments[1].language);
    const reconstructed = extractPlainTextFromHast(tree);
    assert.equal(
      reconstructed,
      sample.code,
      `${sample.name}: highlighted AST altered characters or whitespace`
    );

    const markup = renderToStaticMarkup(
      React.createElement(CodeBlock, {
        code: segments[1].content,
        language: segments[1].language,
        displayLanguage: segments[1].displayLanguage,
      })
    );
    assert.ok(markup.includes('<pre'), `${sample.name}: missing <pre>`);
    assert.ok(markup.includes('<code'), `${sample.name}: missing <code>`);
    assert.ok(markup.includes('hljs-'), `${sample.name}: missing syntax highlighting classes`);
    assert.ok(!markup.includes('katex'), `${sample.name}: KaTeX must not touch code`);
    const plain = decodePlainFromHtml(markup);
    for (const ident of sample.mustContainIdentifiers) {
      assert.ok(
        plain.includes(ident),
        `${sample.name}: identifier "${ident}" was corrupted or split in rendered output`
      );
    }
  }
});

runTest('Unfenced multiline code detection works across Python, Java, C, C++, JS, TS, SQL, HTML, CSS, Bash', () => {
  const unfencedTargets = [
    'Python',
    'Java',
    'C',
    'C++',
    'JavaScript',
    'TypeScript',
    'SQL',
    'HTML',
    'CSS',
    'Bash',
    'C#',
    'Go',
    'Rust',
    'PHP',
    'Ruby',
    'Kotlin',
    'Swift',
  ];

  for (const name of unfencedTargets) {
    const sample = LANGUAGE_SAMPLES.find((s) => s.name === name)!;
    const detected = detectUnfencedCode(sample.code, sample.subjectHint);
    assert.equal(detected.isCode, true, `${name}: failed unfenced code detection`);

    const workHtml = renderToStaticMarkup(
      React.createElement(MathWorkBlock, {
        work: sample.code,
        subjectArea: sample.subjectHint,
      })
    );
    assert.ok(!workHtml.includes('katex'), `${name}: MathWorkBlock mistakenly sent code to KaTeX`);
    assert.ok(workHtml.includes('hljs-'), `${name}: MathWorkBlock should syntax-highlight unfenced code`);

    const plainText = decodePlainFromHtml(workHtml);
    for (const ident of sample.mustContainIdentifiers) {
      assert.ok(
        plainText.includes(ident),
        `${name}: MathWorkBlock corrupted identifier "${ident}"`
      );
    }
  }
});

runTest('Preserves pure mathematical expressions in KaTeX without misclassifying as code', () => {
  const mathCases = [
    '150 / 3 = 50 km/h',
    'x = (-b ± sqrt(b^2 - 4ac)) / (2a)',
    '[[1, 2], [3, 4]] * [[5, 6], [7, 8]] = [[19, 22], [43, 50]]',
    'v_0 = 0, a = 4 m/s^2, t = 5 s\nv = v_0 + a * t = 20 m/s',
    'd/dx (3x^2 + 2x) = 6x + 2',
  ];

  for (const expr of mathCases) {
    const detected = detectUnfencedCode(expr, 'Physics');
    assert.equal(detected.isCode, false, `Math expression misclassified as code: ${expr}`);

    const html = renderToStaticMarkup(
      React.createElement(MathWorkBlock, { work: expr, subjectArea: 'Mathematics' })
    );
    assert.ok(html.includes('katex'), `Math expression should render via KaTeX: ${expr}`);
    assert.ok(!html.includes('hljs-'), `Math expression should not render as CodeBlock: ${expr}`);
  }

  // Word-problem snake_case arithmetic should not become a CodeBlock nor corrupt total_cost into subscript
  const wordArith = 'total_cost = 15 * 4 = 60';
  assert.equal(detectUnfencedCode(wordArith, 'Mathematics').isCode, false);
  const wordHtml = renderToStaticMarkup(
    React.createElement(MathWorkBlock, { work: wordArith, subjectArea: 'Mathematics' })
  );
  assert.ok(!wordHtml.includes('hljs-'));
  assert.ok(decodePlainFromHtml(wordHtml).includes('total_cost = 15 * 4 = 60'));
});

runTest('Keeps identifiers unsplit in inline code, explanations, and MathWorkBlock fallback lines', () => {
  assert.equal(isCodeLikeLine('total_weight = next_node'), true);
  assert.equal(isCodeLikeLine('System.out.println("done");'), true);
  assert.equal(isCodeLikeLine('console.log(total_weight);'), true);

  const mdHtml = renderToStaticMarkup(
    React.createElement(MarkdownText, {
      text: 'Use `total_weight` and `next_node` with `System.out.println(a * b)` and `console.log($val)` while computing $x^2 + 1$. Also note a * b * c equals product.',
    })
  );
  const plainMd = mdHtml.replace(/<[^>]+>/g, '');
  assert.ok(plainMd.includes('total_weight'));
  assert.ok(plainMd.includes('next_node'));
  assert.ok(plainMd.includes('System.out.println(a * b)'));
  assert.ok(plainMd.includes('console.log($val)'));
  assert.ok(plainMd.includes('a * b * c'));
  assert.ok(mdHtml.includes('katex'));
});

runTest('SolveView separates code blocks from explanations and preserves exact Python/Java/C/C++/JS formatting', () => {
  const sampleSolve: SolveResponse = {
    isReadable: true,
    isAmbiguous: false,
    detectedQuestion:
      'Fix the bug in the following Python function:\n```python\ndef sum_edges(edges):\n    total_weight = 0\n    for next_node, weight in edges:\n        total_weight += weight\n    return total_weight\n```',
    givenInfo: 'Input list `edges` of `(next_node, weight)` pairs.',
    subjectArea: 'Python',
    methodSummary: 'Accumulate each edge weight into `total_weight` while iterating over `next_node`.',
    steps: [
      {
        stepNumber: 1,
        title: 'Update `total_weight` inside the loop',
        work: [
          'def sum_edges(edges):',
          '    total_weight = 0',
          '    for next_node, weight in edges:',
          '        # Add current edge weight',
          '        total_weight += weight',
          '    return total_weight',
        ].join('\n'),
        explanation:
          'Initialize `total_weight` to 0 before the loop starts. On each iteration, unpack `next_node` and `weight` and add `weight` into `total_weight`.',
      },
    ],
    finalAnswer:
      '```python\ndef sum_edges(edges):\n    total_weight = 0\n    for next_node, weight in edges:\n        total_weight += weight\n    return total_weight\n```',
    verificationTip: 'Test with `[(1, 5), (2, 10)]` to confirm `total_weight` equals `15`.',
    keyConceptLearned: 'Accumulator variables like `total_weight` must be initialized outside loops.',
    verificationStatus: 'unverified',
  };

  const solveHtml = renderToStaticMarkup(
    React.createElement(SolveView, {
      data: sampleSolve,
      languageInfo: SUPPORTED_LANGUAGES[0],
      learningModeInfo: LEARNING_MODES[0],
      onAskFollowUpInChat: () => {},
      onSwitchToNotes: () => {},
    })
  );

  // Code blocks rendered inside <pre><code class="studymate-code ...">, never inside KaTeX
  assert.ok(solveHtml.includes('studymate-code'));
  assert.ok(!solveHtml.includes('katex'));
  assert.ok(solveHtml.includes('hljs-keyword'));

  const codeMatches = [...solveHtml.matchAll(/<code class="studymate-code[^"]*">([\s\S]*?)<\/code>/g)];
  assert.equal(codeMatches.length, 3, 'Question, Step work, and Final Answer should render 3 CodeBlocks');

  const stepCodePlain = codeMatches[1][1]
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'");

  assert.equal(
    stepCodePlain,
    sampleSolve.steps[0].work,
    'Step code block must preserve exact indentation, comments, and line breaks'
  );
});

runTest('segmentSolveContent keeps leading prose label separate from unfenced code in finalAnswer', () => {
  const input = [
    'Corrected Java solution:',
    'public class Test {',
    '    public static void main(String[] args) {',
    '        System.out.println("ok");',
    '    }',
    '}',
  ].join('\n');

  const segs = segmentSolveContent(input, { detectUnfenced: true, subjectHint: 'Java' });
  assert.equal(segs.length, 2);
  assert.equal(segs[0].type, 'text');
  assert.equal(segs[0].content, 'Corrected Java solution:');
  assert.equal(segs[1].type, 'code');
  assert.equal(segs[1].language, 'java');
  assert.ok(segs[1].content.startsWith('public class Test {'));
});

console.log(`\nTotal: ${passed + failed}, Passed: ${passed}, Failed: ${failed}`);
if (failed > 0) {
  process.exit(1);
}
