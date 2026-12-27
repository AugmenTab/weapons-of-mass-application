import { describe, expect, it } from 'vitest';
import { planPacket, type FormField } from '../../src/application';
import { parseItems } from '../../src/owner-profile';

/** A fictional owner. */
const b = { state: 'stated', confidence: 'documented', sources: [] };
const id = (field: string, value: string) => ({ ...b, id: field, kind: 'identity', field, value });
const answer = (item: string, question: string, text: string, over = {}) => ({
  ...b,
  id: item,
  kind: 'answer',
  topic: 'other',
  question,
  answer: text,
  ...over,
});
const facts = parseItems('facts', [
  id('name', 'Robin Placeholder'),
  id('email', 'robin@example.test'),
  id('phone', '555 0100'),
  id('location', 'Ohio'),
]);
const SPONSOR = 'Will you now or in the future require sponsorship?';
const answers = parseItems('answers', [
  answer('sponsor', SPONSOR, 'No', { topic: 'sponsorship' }),
  answer('terms', 'I agree to the terms of use', 'Yes'),
]);
const field = (label: string, over: Partial<FormField> = {}): FormField => ({
  id: label,
  label,
  type: 'text',
  required: true,
  maxLength: null,
  ...over,
});
const resume = field('Resume/CV', { type: 'file' });
const plan = (...fields: FormField[]) => planPacket([...fields, resume], { facts, answers });
const codes = (...fields: FormField[]) => plan(...fields).blocks.map((x) => x.code);
const YES_NO = { type: 'radio' as const, options: ['Yes', 'No'] };

describe('what goes into an application', () => {
  it('takes every value from one approved item and names it', () => {
    const p = plan(field('Full name ✱'), field('Email'), field(`${SPONSOR} *`, YES_NO));
    expect(p.blocks).toEqual([]);
    expect(p.entries.map((e) => [e.value, e.authority])).toEqual([
      ['Robin Placeholder', { by: 'fact', item_id: 'name' }],
      ['robin@example.test', { by: 'fact', item_id: 'email' }],
      ['No', { by: 'answer', item_id: 'sponsor' }],
      [null, { by: 'approved_resume' }],
    ]);
  });
  // The inherited resolver answered every one of these by itself.
  it.each([
    ['Are you legally authorized to work in the United States?', YES_NO],
    ['Will you require sponsorship to work in Canada?', YES_NO],
    ['When can you start?', { type: 'date' as const }],
    ['What is your notice period?', {}],
    ['Are you willing to travel?', YES_NO],
    ['Are you willing to relocate?', YES_NO],
    ['Have you applied here before?', YES_NO],
    ['How did you hear about this job?', {}],
    ['First name', {}],
    ['Why do you want to work here?', { type: 'textarea' as const }],
  ])('stops at a required question nobody approved an answer for: %s', (label, over) => {
    expect(plan(field(label, over)).blocks).toEqual([
      { code: 'no_approved_answer', field_id: label, question: label },
    ]);
    const optional = plan(field(label, { ...over, required: false }));
    expect([optional.blocks, optional.blank]).toEqual([[], [label]]);
  });
  it.each([
    ['I agree to the terms of use', { type: 'checkbox' as const, options: ['Yes'] }],
    ['Arbitration agreement', { type: 'select' as const, options: ['I acknowledge'] }],
    ['Data processing', { type: 'checkbox' as const, description: 'I consent to processing.' }],
    ['I certify that my answers are true and complete', { type: 'checkbox' as const }],
    ['Signature', {}],
  ])('never agrees for the owner, not even with an approved answer: %s', (label, over) => {
    expect(codes(field(label, over))).toEqual(['consent']);
    const optional = plan(field(label, { ...over, required: false }));
    expect([optional.blocks, optional.entries.length]).toEqual([[], 1]);
  });
  it('declines to identify, or stops', () => {
    const declining = field('Gender', { type: 'select', options: ['Male', 'Decline to answer'] });
    expect(plan(declining).entries[0]).toMatchObject({
      value: 'Decline to answer',
      authority: { by: 'refusal_policy' },
    });
    expect(codes(field('Gender', { type: 'select', options: ['Male', 'Female'] }))).toEqual([
      'self_identification',
    ]);
  });
  it('stops where the form does not take the exact answer', () => {
    const options = ['No, not at this time', 'Yes'];
    expect(codes(field(SPONSOR, { type: 'select', options }))).toEqual(['answer_not_offered']);
    expect(codes(field('Full name', { maxLength: 5 }))).toEqual(['answer_too_long']);
    expect(codes(field(SPONSOR, { hint: 'large-list' }))).toEqual(['control_not_read']);
    expect(codes(field('Work sample', { type: 'file' }))).toEqual(['upload_not_approved']);
    expect(planPacket([], { facts, answers }).blocks[0]!.code).toBe('no_resume_field');
  });
  it('does not choose between two approved answers', () => {
    const two = [...answers, ...parseItems('answers', [answer('again', SPONSOR, 'Yes')])];
    const p = planPacket([field(SPONSOR, YES_NO), resume], { facts, answers: two });
    expect(p.blocks.map((x) => x.code)).toEqual(['answers_disagree']);
  });
  it('uses nothing that is unknown, absent or unsettled', () => {
    for (const state of ['unknown', 'absent', 'disputed']) {
      const a = parseItems('answers', [answer('x', 'Notice period', 'Two weeks', { state })]);
      const p = planPacket([field('Notice period'), resume], { facts, answers: a });
      expect(p.blocks.map((x) => x.code)).toEqual(['no_approved_answer']);
    }
  });
});
