import { expect, it } from 'vitest';

import { dictatedText } from './dictation';

const partial = (text: string) => ({ text, closed: false });
const closed = (text: string) => ({ text, closed: true });

it('replaces the running transcript and keeps what was typed', () => {
  const heard = dictatedText('Please');
  expect(heard(partial('run'))).toBe('Please run');
  expect(heard(partial('run the tests'))).toBe('Please run the tests');
  expect(dictatedText('Line one\n')(partial('two'))).toBe('Line one\ntwo');
});

it('keeps an ended utterance when the recognizer starts over', () => {
  const heard = dictatedText('');
  heard(partial('run the tests'));
  expect(heard(closed('Run the tests.'))).toBe('Run the tests.');
  expect(heard(partial('then'))).toBe('Run the tests. then');
  expect(heard(closed('Then commit.'))).toBe('Run the tests. Then commit.');
  expect(heard(partial('stop'))).toBe('Run the tests. Then commit. stop');
});

it('does not repeat an utterance the next report still contains', () => {
  const heard = dictatedText('');
  heard(closed('Run the tests.'));
  expect(heard(partial('Run the tests then commit'))).toBe('Run the tests then commit');
});

it('ignores an empty report', () => {
  const heard = dictatedText('Hi');
  expect(heard(partial(''))).toBe('Hi');
  heard(partial('run'));
  expect(heard(closed(''))).toBe('Hi run');
  expect(heard(partial('stop'))).toBe('Hi run stop');
});
