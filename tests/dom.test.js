/**
 * Tests for safe DOM construction — the XSS regression guard.
 */

import { describe, expect, it } from 'vitest';
import { el, renderStatus } from '../src/core/dom.js';
import { FetchError } from '../src/core/net.js';

describe('el()', () => {
  it('renders feed text as text, never as markup', () => {
    // This is the regression test for v1's core defect: it interpolated
    // feed values into innerHTML, so a description containing a tag was
    // parsed as markup.
    const node = el('td', { text: '<img src=x onerror=alert(1)>' });
    expect(node.querySelector('img')).toBeNull();
    expect(node.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('sets attribute values safely even with quotes', () => {
    const node = el('td', { title: 'a" onmouseover="alert(1)' });
    expect(node.getAttribute('title')).toBe('a" onmouseover="alert(1)');
    expect(node.getAttribute('onmouseover')).toBeNull();
  });

  it('skips null, undefined and false props', () => {
    const node = el('div', { class: null, hidden: false, 'data-x': undefined });
    expect(node.hasAttribute('hidden')).toBe(false);
    expect(node.className).toBe('');
  });

  it('renders boolean true as an empty attribute', () => {
    expect(el('input', { disabled: true }).hasAttribute('disabled')).toBe(true);
  });

  it('appends element and text children', () => {
    const node = el('p', {}, ['before ', el('strong', { text: 'bold' }), ' after']);
    expect(node.textContent).toBe('before bold after');
    expect(node.querySelector('strong')).not.toBeNull();
  });

  it('filters out falsy children so conditionals are safe inline', () => {
    const node = el('div', {}, ['a', null, false, undefined, 'b']);
    expect(node.textContent).toBe('ab');
  });
});

describe('renderStatus', () => {
  it('reflects each feed state in class and text', () => {
    const node = document.createElement('span');
    renderStatus(node, 'ok');
    expect(node.className).toContain('status-ok');
    expect(node.textContent).toBe('Live');

    renderStatus(node, 'error', {
      error: new FetchError('HTTP 503 from /api/x', { status: 503 }),
      retryInMs: 30000,
    });
    expect(node.className).toContain('status-error');
    expect(node.textContent).toBe('Offline');
    // The reason in plain words. The raw error is for the console, not the reader.
    expect(node.title).toBe('The source answered with error 503. Trying again in 30 s.');
  });

  it('does not throw on a missing node', () => {
    expect(() => renderStatus(null, 'ok')).not.toThrow();
  });
});
