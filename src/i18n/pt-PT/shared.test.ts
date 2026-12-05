// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { cloudTexts } from './cloud';
import { orList } from './shared';

describe('orList', () => {
  it('joins with commas and "ou" before the last', () => {
    expect(orList([])).toBe('');
    expect(orList(['a'])).toBe('a');
    expect(orList(['a', 'b'])).toBe('a ou b');
    expect(orList(['a', 'b', 'c'])).toBe('a, b ou c');
  });

  it('names only the cloud services offered on the landing page', () => {
    const intro = cloudTexts.cloud.landingJoin.intro;
    expect(intro(['OneDrive', 'Google Drive', 'Dropbox'])).toBe(
      'abre a casa que guardaste no OneDrive, no Google Drive ou no Dropbox, por exemplo a partir de outro aparelho.',
    );
    expect(intro(['Dropbox'])).toBe(
      'abre a casa que guardaste no Dropbox, por exemplo a partir de outro aparelho.',
    );
  });
});
