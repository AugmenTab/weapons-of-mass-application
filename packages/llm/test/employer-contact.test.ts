import { describe, expect, it } from 'vitest';
import { soundContact } from '../src/job-search';

const own = 'https://www.hazel.example/privacy';
const [a, b, c] = ['https://one.example/hazel', 'https://two.example/h', 'https://one.example/h2'];
const none = { value: null, pages: [] as string[] };
const reply = (over: object) => ({
  domain: 'hazel.example',
  phone: none,
  address: none,
  email: none,
  ...over,
});
const phone = (value: string, pages: string[]) => reply({ phone: { value, pages } });

describe('what may stand in a record as contact of an employer', () => {
  it('is what its own site says, or two others', () => {
    const at = (pages: string[], seen = pages) =>
      soundContact(phone('+1 555.201.3000', pages), seen)!.phone;
    expect(at([own])).toBe('(555) 201-3000');
    expect(at([a, b])).toBe('(555) 201-3000');
    expect(at([a])).toBeNull();
    expect(at([a, c])).toBeNull(); // twice on one site is one voice
    expect(at([own], [a])).toBeNull(); // no search returned it
  });
  it('takes no number that is none', () => {
    for (const n of ['555-HAZEL', '201-3000', '+44 20 7946 0000', '555 201 30001'])
      expect(soundContact(phone(n, [own]), [own])!.phone).toBeNull();
  });
  it('takes an address as a whole, and an e-mail address of its own site only', () => {
    const value = { street: '1 Main St', city: 'Dayton', state: 'OH', postal_code: '45402' };
    const at = (v: object) =>
      soundContact(reply({ address: { value: v, pages: [own] } }), [own])!.address;
    expect(at(value)).toEqual(value);
    expect(at({ ...value, postal_code: '' })).toBeNull();
    const mail = (v: string) =>
      soundContact(reply({ email: { value: v, pages: [own] } }), [own])!.email;
    expect(mail('hello@hazel.example')).toBe('hello@hazel.example');
    expect(mail('someone@mail.example')).toBeNull();
  });
  it('takes no job board for the site of the employer', () => {
    const board = 'https://boards.greenhouse.io/hazel';
    const r = { ...phone('555 201 3000', [board]), domain: 'greenhouse.io' };
    expect(soundContact(r, [board])!.phone).toBeNull();
  });
});
