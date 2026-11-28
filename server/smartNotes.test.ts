import assert from 'node:assert/strict';
import {
  buildSmartNotesPrompt,
  buildSmartNotesSystemInstruction,
} from './gemini.ts';
import { parseStudyRequestBody, STUDY_LIMITS } from './validation.ts';
import { parseRichContentBlocks } from '../src/utils/smartNotesPdf.ts';
import { extractCleanTopic } from '../src/utils/intentRouter.ts';

interface TestCase {
  name: string;
  run: () => void;
}

const tests: TestCase[] = [
  {
    name: 'Smart Notes validation accepts long multi-part prompts (>1000 and >2000 chars) without truncation',
    run: () => {
      const longPrompt = [
        'Operating Systems Process Management Comprehensive Notes:',
        '1. Program vs Process (memory segments: text, data, heap, stack).',
        '2. Process State Transitions (New, Ready, Running, Waiting/Blocked, Terminated, Suspended states and exact transition triggers).',
        '3. Complete Process Control Block (PCB) contents and purpose of every field.',
        '4. Step-by-step Context Switching flow and CPU/TLB overhead.',
        '5. Process vs Thread detailed comparison table.',
        '6. Common exam traps, mistakes, beginner examples, and Quick Revision Summary.',
        ' '.repeat(5),
        `${'Additional subtopics and detailed instructions. '.repeat(60)}End.`,
      ].join('\n');

      assert.ok(longPrompt.length > 2500, `Expected >2500 chars, got ${longPrompt.length}`);

      const parsed = parseStudyRequestBody(
        {
          topic: longPrompt,
          language: 'en',
          learningMode: 'revision',
        },
        { maxTopicLength: STUDY_LIMITS.maxNotesTopicLength }
      );

      assert.ok(parsed, 'Long Smart Notes prompt must be accepted');
      assert.equal(parsed.topic, longPrompt.trim(), 'Prompt must not be truncated');
      assert.equal(parsed.language, 'en');
      assert.equal(parsed.learningMode, 'revision');

      // Over 8000-char Smart Notes limit must be rejected cleanly
      assert.equal(
        parseStudyRequestBody(
          {
            topic: 'x'.repeat(STUDY_LIMITS.maxNotesTopicLength + 1),
            language: 'en',
            learningMode: 'revision',
          },
          { maxTopicLength: STUDY_LIMITS.maxNotesTopicLength }
        ),
        null
      );

      // Ensure extractCleanTopic also preserves full long prompt without truncation
      const prefixed = `Create smart notes on ${longPrompt}`;
      const cleaned = extractCleanTopic(prefixed, 'notes');
      assert.equal(cleaned, longPrompt.trim(), 'extractCleanTopic must not truncate long prompts');
    },
  },
  {
    name: 'Smart Notes validation preserves empty-input, language, and mode checks while other defaults remain intact',
    run: () => {
      assert.equal(
        parseStudyRequestBody(
          { topic: '   ', language: 'en', learningMode: 'new' },
          { maxTopicLength: STUDY_LIMITS.maxNotesTopicLength }
        ),
        null
      );
      assert.equal(
        parseStudyRequestBody(
          { topic: '', language: 'en', learningMode: 'new' },
          { maxTopicLength: STUDY_LIMITS.maxNotesTopicLength }
        ),
        null
      );
      assert.equal(
        parseStudyRequestBody(
          { topic: 'Operating Systems', language: 'en', learningMode: 'invalid-mode' },
          { maxTopicLength: STUDY_LIMITS.maxNotesTopicLength }
        ),
        null
      );

      const defaultLang = parseStudyRequestBody(
        { topic: 'Operating Systems', language: '', learningMode: 'step-by-step' },
        { maxTopicLength: STUDY_LIMITS.maxNotesTopicLength }
      );
      assert.ok(defaultLang);
      assert.equal(defaultLang.language, 'auto');
      assert.equal(defaultLang.learningMode, 'step-by-step');

      // Default limit (1000) still applies when maxTopicLength is not overridden
      assert.equal(
        parseStudyRequestBody({ topic: 'a'.repeat(1001), language: 'en', learningMode: 'new' }),
        null
      );
    },
  },
  {
    name: 'Smart Notes prompt and system instruction remove section caps and enforce full coverage of all requested topics',
    run: () => {
      const prompt = buildSmartNotesPrompt(
        'Operating Systems: Process vs Program, Process State Transitions, complete PCB contents, Context Switching steps, Process vs Thread comparison, common exam traps, and quick revision summary',
        'new'
      );
      const sys = buildSmartNotesSystemInstruction(
        'Respond in English.',
        "Explain Like I'm New: Use simple language.",
        'new'
      );

      assert.ok(!/3 to 4 structured sections/i.test(sys), 'Must not cap at 3 to 4 sections');
      assert.ok(/Do NOT cap at 3-4 sections/i.test(sys));
      assert.ok(/NEVER drop or compress away a requested topic/i.test(sys));
      assert.ok(/Do NOT omit or skip any requested topic/i.test(prompt));
      assert.ok(/Markdown pipe table/i.test(sys));
      assert.ok(/fenced text diagram block/i.test(sys));
      assert.ok(/EXAM CONCEPTS, COMMON MISTAKES & CONCEPTUAL TRAPS/i.test(sys));
      assert.ok(/Quick Revision Summary/i.test(sys));
      assert.ok(/BEGINNER-FRIENDLY LANGUAGE RULE/i.test(sys));
      assert.ok(/Avoid unnecessary repetition/i.test(sys));
    },
  },
  {
    name: 'Smart Notes system instruction enforces OS completeness details (State Transitions, PCB, Context Switching, Process vs Thread)',
    run: () => {
      const sys = buildSmartNotesSystemInstruction(
        'Respond in English.',
        'Exam Revision Mode',
        'revision'
      );

      assert.ok(/Process State Transitions/i.test(sys));
      assert.ok(/New, Ready, Running, Waiting\/Blocked, and Terminated/i.test(sys));
      assert.ok(/PCB contents/i.test(sys));
      assert.ok(/Program Counter/i.test(sys));
      assert.ok(/Memory Management Info/i.test(sys));
      assert.ok(/I\/O Status/i.test(sys));
      assert.ok(/Context Switching/i.test(sys));
      assert.ok(/Process vs Thread/i.test(sys));
      assert.ok(/comparison table/i.test(sys));
    },
  },
  {
    name: 'Smart Notes mode guidance adapts cleanly for beginner (new) vs exam revision modes',
    run: () => {
      const beginnerPrompt = buildSmartNotesPrompt('CPU Scheduling', 'new');
      const revisionPrompt = buildSmartNotesPrompt('CPU Scheduling', 'revision');
      const beginnerSys = buildSmartNotesSystemInstruction('English', 'New', 'new');
      const revisionSys = buildSmartNotesSystemInstruction('English', 'Revision', 'revision');

      assert.ok(/beginner-friendly language/i.test(beginnerPrompt));
      assert.ok(/BEGINNER-FRIENDLY LANGUAGE RULE/i.test(beginnerSys));
      assert.ok(/high-yield exam takeaways/i.test(revisionPrompt));
      assert.ok(!/BEGINNER-FRIENDLY LANGUAGE RULE/i.test(revisionSys));
    },
  },
  {
    name: 'Rich block parser extracts Markdown comparison tables and fenced flow/state diagrams cleanly',
    run: () => {
      const summary = [
        'A process moves through several lifecycle states managed by the OS scheduler.',
        '',
        '```text',
        '[New] --(admitted)--> [Ready] --(dispatch)--> [Running] --> [Terminated]',
        '                         ^                        |',
        '                         +--(I/O done)-- [Waiting] <--(I/O wait)--+',
        '```',
        '',
        '| Aspect | Process | Thread |',
        '| --- | --- | --- |',
        '| Address Space | Separate virtual memory | Shared within process |',
        '| Context Switch Cost | High (page table + TLB flush) | Low (registers + stack only) |',
      ].join('\n');

      const blocks = parseRichContentBlocks(summary);
      const diagramBlock = blocks.find((b) => b.type === 'formula');
      const tableBlock = blocks.find((b) => b.type === 'table');

      assert.ok(diagramBlock && diagramBlock.type === 'formula', 'Expected diagram block');
      assert.equal(diagramBlock.lines.length, 3);
      assert.ok(diagramBlock.lines[0].includes('[New] --(admitted)--> [Ready]'));

      assert.ok(tableBlock && tableBlock.type === 'table', 'Expected comparison table block');
      assert.deepEqual(tableBlock.headers, ['Aspect', 'Process', 'Thread']);
      assert.equal(tableBlock.rows.length, 2);
      assert.equal(tableBlock.rows[0][1], 'Separate virtual memory');
      assert.equal(tableBlock.rows[1][2], 'Low (registers + stack only)');
    },
  },
];

let failed = 0;
for (const t of tests) {
  try {
    t.run();
    console.log(`PASS: ${t.name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${t.name}`);
    console.error(err);
  }
}

console.log(`\nTotal: ${tests.length}, Passed: ${tests.length - failed}, Failed: ${failed}`);
if (failed > 0) {
  process.exit(1);
}
