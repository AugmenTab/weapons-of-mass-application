import { describe, expect, it } from 'vitest';
import {
  decideSelfIdentification,
  isRefusal,
  isSelfIdentificationLabel,
  refusalOption,
} from '../src/index';

describe('isRefusal: the whole text is an explicit refusal', () => {
  it.each([
    'Decline To Self Identify',
    'Decline to self-identify',
    'I decline to self-identify for protected veteran status',
    "I don't wish to answer",
    'I don\u2019t wish to answer',
    'I do not want to answer',
    'I prefer not to say',
    'Prefer not to say',
    'Prefer not to answer',
    'Choose not to disclose',
    'I choose not to self-identify',
    'Prefer not to disclose my gender identity',
    "I'd rather not say",
    'Decline to state',
    'Prefer not to disclose my sex assigned at birth',
  ])('%s', (t) => expect(isRefusal(t)).toBe(true));

  it.each([
    'she/her, prefer not to share publicly',
    'Prefer not to say (she/her)',
    'Prefer not to say, but I am a veteran',
    'Woman - prefer not to say more',
    'I do not wish to identify as a protected veteran',
    'I am not a protected veteran',
    'I prefer not to use pronouns',
    'I prefer not to work with others',
    'Prefer to self-describe',
    'No',
    'Other',
    '',
  ])('not a refusal: %s', (t) => expect(isRefusal(t)).toBe(false));

  it('refusalOption skips a mixed option and returns the pure one, or null', () => {
    const mixed = 'she/her, prefer not to share publicly';
    expect(refusalOption([mixed, 'Prefer not to say'])).toBe('Prefer not to say');
    expect(refusalOption([mixed, 'he/him'])).toBeNull();
    expect(refusalOption(undefined)).toBeNull();
  });
});

describe('isSelfIdentificationLabel', () => {
  it.each([
    'Preferred pronouns',
    'Sex',
    'Sex assigned at birth',
    'Are you male or female?',
    'National origin',
    'Protected veterans',
    'Race/Ethnicity',
    'Are you a member of the military?',
    'What is your religion?',
    'What are your political beliefs?',
    'Diversity statement',
    'Describe your commitment to diversity, equity and inclusion',
    'How has your identity shaped your work?',
  ])('%s', (l) => expect(isSelfIdentificationLabel(l)).toBe(true));
  it.each([
    'Are you a registered sex offender?',
    'Experience with sex trafficking prevention',
    'How do you debug race conditions?',
    'Experience with military systems',
    'Do you need a religious accommodation?',
    'Experience with identity and access management',
    'Personal identity verification (PIV) card held',
    'Full name',
  ])('not: %s', (l) => expect(isSelfIdentificationLabel(l)).toBe(false));
});

describe('decideSelfIdentification', () => {
  const pronouns = { label: 'Pronouns', type: 'text', required: true };
  it('a required pronouns field too short for the refusal stops', () => {
    expect(decideSelfIdentification({ ...pronouns, maxLength: 10 })).toEqual({
      action: 'stop',
      why: 'refusal-not-accepted',
    });
    expect(decideSelfIdentification({ ...pronouns, maxLength: 17 })).toEqual({
      action: 'refuse',
      value: 'Prefer not to say',
    });
  });
  it('a control the page could not read is not treated as free text', () => {
    expect(decideSelfIdentification({ ...pronouns, hint: 'large-list' }).action).toBe('stop');
  });
});
