import assert from 'node:assert/strict';
import type { ChatApiMessage, ChatMessage, ImageAttachment } from '../types/study.ts';
import { prepareMessageEditTurn } from './messageEdit.ts';
import {
  EXPLAIN_QUIZ_VALIDATION_ERROR,
  SOLVE_LENGTH_ERROR,
} from './studyValidation.ts';

interface TestCase {
  name: string;
  run: () => void;
}

const sampleImage: ImageAttachment = {
  mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  previewUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  name: 'problem.png',
};

const tests: TestCase[] = [
  {
    name: 'Editing the latest user message updates it in place and preserves mode across chat, solve, explain, notes, and quiz',
    run: () => {
      const modes = [
        { composerMode: 'chat' as const, text: 'What is time complexity?', expected: 'chat' as const },
        { composerMode: 'solve' as const, text: 'Solve 2x + 4 = 10', expected: 'solve' as const },
        { composerMode: 'explain' as const, text: 'Binary Search', expected: 'explain' as const },
        { composerMode: 'notes' as const, text: 'Deadlock in OS', expected: 'notes' as const },
        { composerMode: 'quiz' as const, text: 'CPU Scheduling', expected: 'quiz' as const },
      ];

      for (const item of modes) {
        const messages: ChatMessage[] = [
          {
            id: 'u-1',
            firestoreId: 'fs-u-1',
            role: 'user',
            text: 'Original prompt',
            composerMode: item.composerMode,
            featureKind: item.expected,
            timestamp: 100,
          },
          {
            id: 'a-1',
            firestoreId: 'fs-a-1',
            role: 'assistant',
            text: 'Original response',
            featureKind: item.expected,
            timestamp: 200,
          },
        ];
        const history: ChatApiMessage[] = [
          { role: 'user', text: 'Original prompt' },
          { role: 'model', text: 'Original response' },
        ];

        const res = prepareMessageEditTurn({
          messages,
          chatApiHistory: history,
          messageId: 'u-1',
          editedRawText: `  ${item.text}  `,
          language: 'en',
          learningMode: 'new',
        });

        assert.equal(res.ok, true, `Edit should succeed for mode ${item.composerMode}`);
        if (!res.ok) continue;

        assert.equal(res.editedIndex, 0);
        assert.equal(res.resolvedFeature, item.expected);
        assert.equal(res.updatedUserMessage.id, 'u-1');
        assert.equal(res.updatedUserMessage.text, item.text);
        assert.equal(res.nextMessages.length, 1);
        assert.equal(res.nextApiHistory.length, 1);
        assert.deepEqual(res.nextApiHistory[0], { role: 'user', text: item.text });
        assert.deepEqual(res.replacedFirestoreIds, ['fs-u-1', 'fs-a-1']);
      }
    },
  },
  {
    name: 'Editing an earlier user message preserves prior turns and truncates stale subsequent messages',
    run: () => {
      const messages: ChatMessage[] = [
        {
          id: 'u-1',
          firestoreId: 'fs-1',
          role: 'user',
          text: 'Solve this equation from photo',
          hasImage: true,
          imageName: 'problem.png',
          imageAttachment: sampleImage,
          composerMode: 'solve',
          featureKind: 'solve',
          timestamp: 100,
        },
        {
          id: 'a-1',
          firestoreId: 'fs-2',
          role: 'assistant',
          text: 'x = 5',
          featureKind: 'solve',
          timestamp: 200,
        },
        {
          id: 'u-2',
          firestoreId: 'fs-3',
          role: 'user',
          text: 'Explain why step 2 works',
          composerMode: 'chat',
          featureKind: 'chat',
          timestamp: 300,
        },
        {
          id: 'a-2',
          firestoreId: 'fs-4',
          role: 'assistant',
          text: 'Step 2 isolates x.',
          featureKind: 'chat',
          timestamp: 400,
        },
        {
          id: 'u-3',
          firestoreId: 'fs-5',
          role: 'user',
          text: 'Give another example',
          composerMode: 'chat',
          featureKind: 'chat',
          timestamp: 500,
        },
        {
          id: 'a-3',
          firestoreId: 'fs-6',
          role: 'assistant',
          text: 'Try 3x - 1 = 8.',
          featureKind: 'chat',
          timestamp: 600,
        },
      ];

      const apiHistory: ChatApiMessage[] = [
        {
          role: 'user',
          text: 'Solve this equation from photo',
          image: { mimeType: sampleImage.mimeType, data: sampleImage.data },
        },
        { role: 'model', text: 'x = 5' },
        { role: 'user', text: 'Explain why step 2 works' },
        { role: 'model', text: 'Step 2 isolates x.' },
        { role: 'user', text: 'Give another example' },
        { role: 'model', text: 'Try 3x - 1 = 8.' },
      ];

      const res = prepareMessageEditTurn({
        messages,
        chatApiHistory: apiHistory,
        messageId: 'u-2',
        editedRawText: 'Explain why step 1 divides by 2',
        language: 'en',
        learningMode: 'step-by-step',
      });

      assert.equal(res.ok, true);
      if (!res.ok) return;

      assert.equal(res.editedIndex, 2);
      assert.equal(res.nextMessages.length, 3);
      assert.equal(res.nextMessages[0], messages[0]);
      assert.equal(res.nextMessages[1], messages[1]);
      assert.equal(res.nextMessages[2].id, 'u-2');
      assert.equal(res.nextMessages[2].text, 'Explain why step 1 divides by 2');

      assert.equal(res.nextApiHistory.length, 3);
      assert.deepEqual(res.nextApiHistory[0], apiHistory[0]);
      assert.deepEqual(res.nextApiHistory[1], apiHistory[1]);
      assert.deepEqual(res.nextApiHistory[2], {
        role: 'user',
        text: 'Explain why step 1 divides by 2',
      });

      assert.deepEqual(res.replacedFirestoreIds, ['fs-3', 'fs-4', 'fs-5', 'fs-6']);
    },
  },
  {
    name: 'Editing an auto-detected message loaded from Firestore (no composerMode) respects intent and reconstructs API history',
    run: () => {
      const messages: ChatMessage[] = [
        {
          id: 'fs-msg-1',
          firestoreId: 'fs-msg-1',
          role: 'user',
          text: 'Create smart notes on TCP/IP',
          timestamp: 100,
        },
        {
          id: 'fs-msg-2',
          firestoreId: 'fs-msg-2',
          role: 'assistant',
          text: '### Smart Notes: TCP/IP',
          timestamp: 200,
        },
      ];

      const res = prepareMessageEditTurn({
        messages,
        chatApiHistory: [],
        messageId: 'fs-msg-1',
        editedRawText: 'Quiz me on TCP/IP layers',
        language: 'en',
        learningMode: 'revision',
      });

      assert.equal(res.ok, true);
      if (!res.ok) return;

      assert.equal(res.resolvedFeature, 'quiz');
      assert.equal(res.cleanTopic, 'TCP/IP layers');
      assert.deepEqual(res.replacedFirestoreIds, ['fs-msg-1', 'fs-msg-2']);
    },
  },
  {
    name: 'Editing a user message with an active imageAttachment preserves the image for resubmission',
    run: () => {
      const messages: ChatMessage[] = [
        {
          id: 'u-img',
          role: 'user',
          text: 'Solve x',
          hasImage: true,
          imageName: 'problem.png',
          imagePreviewUrl: sampleImage.previewUrl,
          imageAttachment: sampleImage,
          composerMode: 'solve',
          timestamp: 100,
        },
        {
          id: 'a-img',
          role: 'assistant',
          text: 'Answer',
          timestamp: 200,
        },
      ];

      const res = prepareMessageEditTurn({
        messages,
        chatApiHistory: [],
        messageId: 'u-img',
        editedRawText: 'Solve only part (b) of this image',
        language: 'en',
        learningMode: 'new',
      });

      assert.equal(res.ok, true);
      if (!res.ok) return;

      assert.equal(res.resolvedFeature, 'solve');
      assert.equal(res.image, sampleImage);
      assert.deepEqual(res.nextApiHistory[0], {
        role: 'user',
        text: 'Solve only part (b) of this image',
        image: { mimeType: sampleImage.mimeType, data: sampleImage.data },
      });
    },
  },
  {
    name: 'Invalid edits (empty text, length overflow, non-user/missing message) are rejected without altering state',
    run: () => {
      const messages: ChatMessage[] = [
        {
          id: 'u-1',
          role: 'user',
          text: 'Explain Merge Sort',
          composerMode: 'explain',
          timestamp: 100,
        },
        {
          id: 'u-solve',
          role: 'user',
          text: 'Solve 1+1',
          composerMode: 'solve',
          timestamp: 150,
        },
        {
          id: 'a-1',
          role: 'assistant',
          text: 'Response',
          timestamp: 200,
        },
        {
          id: 'u-reopened-img',
          role: 'user',
          text: 'Check uploaded photo',
          hasImage: true,
          composerMode: 'solve',
          timestamp: 250,
        },
      ];

      const emptyEdit = prepareMessageEditTurn({
        messages,
        chatApiHistory: [],
        messageId: 'u-1',
        editedRawText: '   \n  ',
        language: 'en',
        learningMode: 'new',
      });
      assert.equal(emptyEdit.ok, false);
      if (!emptyEdit.ok) {
        assert.equal(emptyEdit.error, EXPLAIN_QUIZ_VALIDATION_ERROR);
      }

      const over1000Explain = prepareMessageEditTurn({
        messages,
        chatApiHistory: [],
        messageId: 'u-1',
        editedRawText: 'x'.repeat(1001),
        language: 'en',
        learningMode: 'new',
      });
      assert.equal(over1000Explain.ok, false);

      const over2000Solve = prepareMessageEditTurn({
        messages,
        chatApiHistory: [],
        messageId: 'u-solve',
        editedRawText: 'y'.repeat(2001),
        language: 'en',
        learningMode: 'new',
      });
      assert.equal(over2000Solve.ok, false);
      if (!over2000Solve.ok) {
        assert.equal(over2000Solve.error, SOLVE_LENGTH_ERROR);
      }

      const assistantTarget = prepareMessageEditTurn({
        messages,
        chatApiHistory: [],
        messageId: 'a-1',
        editedRawText: 'Attempt edit on assistant message',
        language: 'en',
        learningMode: 'new',
      });
      assert.equal(assistantTarget.ok, false);

      const reopenedImageEmptyText = prepareMessageEditTurn({
        messages,
        chatApiHistory: [],
        messageId: 'u-reopened-img',
        editedRawText: '   ',
        language: 'en',
        learningMode: 'new',
      });
      assert.equal(reopenedImageEmptyText.ok, false);
    },
  },
  {
    name: 'BUG 1: Editing an Auto-originated message preserves its resolved mode (Solve/Explain/Notes/Quiz) instead of resetting to Auto',
    run: () => {
      const messages: ChatMessage[] = [
        {
          id: 'u-1',
          firestoreId: 'fs-u-1',
          role: 'user',
          text: 'Solve x^2 - 9 = 0',
          composerMode: 'auto',
          featureKind: 'solve',
          timestamp: 100,
        },
        {
          id: 'a-1',
          firestoreId: 'fs-a-1',
          role: 'assistant',
          text: 'x = 3 or x = -3',
          featureKind: 'solve',
          timestamp: 200,
        },
      ];

      // Even though edited text looks conversational ("Check roots again") in a thread,
      // featureKind='solve' must stay 'solve' and NOT re-route via 'auto'.
      const res = prepareMessageEditTurn({
        messages,
        chatApiHistory: [
          { role: 'user', text: 'Solve x^2 - 9 = 0' },
          { role: 'model', text: 'x = 3 or x = -3' },
        ],
        messageId: 'u-1',
        editedRawText: 'Check the roots again please',
        language: 'en',
        learningMode: 'new',
      });

      assert.equal(res.ok, true);
      if (!res.ok) return;

      assert.equal(res.resolvedFeature, 'solve');
      assert.equal(res.updatedUserMessage.featureKind, 'solve');
      assert.equal(res.updatedUserMessage.composerMode, 'solve');
      assert.equal(res.nextMessages.length, 1);

      // Simulate follow-up Explain message originally submitted in Auto mode
      const multiTurn: ChatMessage[] = [
        res.updatedUserMessage,
        {
          id: 'a-1b',
          role: 'assistant',
          text: 'Roots are -3 and 3',
          featureKind: 'solve',
          timestamp: 300,
        },
        {
          id: 'u-2',
          role: 'user',
          text: 'Explain Quadratic Formula',
          composerMode: 'auto',
          featureKind: 'explain',
          timestamp: 400,
        },
        {
          id: 'a-2',
          role: 'assistant',
          text: 'Quadratic formula explanation...',
          featureKind: 'explain',
          timestamp: 500,
        },
      ];

      // In multi-turn history, 'auto' intent detection would have routed this to 'chat',
      // so preserving 'explain' proves original mode metadata wins.
      const resFollowup = prepareMessageEditTurn({
        messages: multiTurn,
        chatApiHistory: [],
        messageId: 'u-2',
        editedRawText: 'Discriminant meaning in Quadratic Formula',
        language: 'en',
        learningMode: 'new',
      });

      assert.equal(resFollowup.ok, true);
      if (!resFollowup.ok) return;
      assert.equal(resFollowup.resolvedFeature, 'explain');
      assert.equal(resFollowup.updatedUserMessage.featureKind, 'explain');
      assert.equal(resFollowup.updatedUserMessage.composerMode, 'explain');
      assert.equal(resFollowup.nextMessages.length, 3);
    },
  },
  {
    name: 'BUG 1: Editing an Adaptive Practice user message preserves practice mode instead of resetting to Auto',
    run: () => {
      const messages: ChatMessage[] = [
        {
          id: 'u-p1',
          role: 'user',
          text: 'Practice CPU Scheduling',
          composerMode: 'practice',
          featureKind: 'practice',
          timestamp: 100,
        },
        {
          id: 'a-p1',
          role: 'assistant',
          text: 'Completed Adaptive Practice',
          featureKind: 'practice',
          timestamp: 200,
        },
      ];

      const res = prepareMessageEditTurn({
        messages,
        chatApiHistory: [
          { role: 'user', text: 'Practice CPU Scheduling' },
          { role: 'model', text: 'Completed Adaptive Practice' },
        ],
        messageId: 'u-p1',
        editedRawText: 'Practice Round Robin CPU Scheduling',
        language: 'en',
        learningMode: 'revision',
      });

      assert.equal(res.ok, true);
      if (!res.ok) return;
      assert.equal(res.resolvedFeature, 'practice');
      assert.equal(res.updatedUserMessage.featureKind, 'practice');
      assert.equal(res.updatedUserMessage.composerMode, 'practice');
      assert.equal(res.cleanTopic, 'Practice Round Robin CPU Scheduling');
    },
  },
  {
    name: 'BUG 1: Sequential edits on the same message preserve mode and never duplicate messages',
    run: () => {
      const initial: ChatMessage[] = [
        {
          id: 'u-n1',
          role: 'user',
          text: 'Operating System Deadlocks',
          composerMode: 'notes',
          featureKind: 'notes',
          timestamp: 100,
        },
        {
          id: 'a-n1',
          role: 'assistant',
          text: '### Smart Notes: Operating System Deadlocks',
          featureKind: 'notes',
          timestamp: 200,
        },
      ];

      const firstEdit = prepareMessageEditTurn({
        messages: initial,
        chatApiHistory: [],
        messageId: 'u-n1',
        editedRawText: 'OS Deadlocks and Bankers Algorithm',
        language: 'en',
        learningMode: 'revision',
      });
      assert.equal(firstEdit.ok, true);
      if (!firstEdit.ok) return;

      const afterFirstRegen: ChatMessage[] = [
        ...firstEdit.nextMessages,
        {
          id: 'a-n2',
          role: 'assistant',
          text: '### Smart Notes: OS Deadlocks and Bankers Algorithm',
          featureKind: 'notes',
          timestamp: 300,
        },
      ];

      const secondEdit = prepareMessageEditTurn({
        messages: afterFirstRegen,
        chatApiHistory: [],
        messageId: 'u-n1',
        editedRawText: 'Deadlock prevention vs avoidance table',
        language: 'en',
        learningMode: 'revision',
      });
      assert.equal(secondEdit.ok, true);
      if (!secondEdit.ok) return;

      assert.equal(secondEdit.resolvedFeature, 'notes');
      assert.equal(secondEdit.updatedUserMessage.featureKind, 'notes');
      assert.equal(secondEdit.updatedUserMessage.composerMode, 'notes');
      assert.equal(secondEdit.nextMessages.length, 1);
      assert.equal(secondEdit.nextApiHistory.length, 1);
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
