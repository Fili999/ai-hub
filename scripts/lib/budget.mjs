import { tFor } from './i18n.mjs';

// Token savings level (optional): Settings → "Token savings" (settings.json, tokens.savingLevel).
// Off by default: standard operation (quality first, savings only on evident waste).
// Each level adds rules cumulatively. No level skips criteria, tests, quality gates, source verification, or security checks:
// savings focus on workflow efficiency, never compromising result quality.

export const SAVING_LEVELS = ['off', 'light', 'medium', 'max'];

export const SAVING_LABELS = { off: 'Off (default)', light: 'Light', medium: 'Medium', max: 'Maximum' };

export const CONTEXT_BUDGET_MODES = ['auto', 'compact', 'standard', 'extended'];

const LEVEL_BUDGETS = {
  off: { maxTokens: 16000, maxFilesRead: 12, maxSkills: 5, maxMemories: 6, maxRamExcerpts: 4, excerptChars: 1200, includeFullBody: true },
  light: { maxTokens: 10000, maxFilesRead: 8, maxSkills: 4, maxMemories: 5, maxRamExcerpts: 3, excerptChars: 800, includeFullBody: false },
  medium: { maxTokens: 6000, maxFilesRead: 5, maxSkills: 3, maxMemories: 4, maxRamExcerpts: 2, excerptChars: 550, includeFullBody: false },
  max: { maxTokens: 3000, maxFilesRead: 3, maxSkills: 2, maxMemories: 3, maxRamExcerpts: 2, excerptChars: 350, includeFullBody: false },
};

const EXPLICIT_BUDGET_TOKENS = {
  compact: 4000,
  standard: 10000,
  extended: 20000,
};

const RULE_COUNTS = {
  off: 0,
  light: 3,
  medium: 3,
  max: 3,
};

/** Rules applicable for a savings level (cumulative). Unknown value defaults to "off". */
export function savingRules(level, t = tFor()) {
  const i = SAVING_LEVELS.indexOf(level);
  if (i <= 0) return { level: 'off', label: t('budget.level.off'), rules: [] };
  const rules = [];
  for (let idx = 1; idx <= i; idx++) {
    const l = SAVING_LEVELS[idx];
    for (let rIdx = 0; rIdx < RULE_COUNTS[l]; rIdx++) {
      rules.push(t(`budget.rule.${l}.${rIdx}`));
    }
  }
  return { level, label: t(`budget.level.${level}`), rules: [...rules, t('budget.always')] };
}

/**
 * Derives concrete deterministic Context Engine retrieval constraints from the existing token-saving level
 * and optional contextBudget setting ('auto' | 'compact' | 'standard' | 'extended').
 * Mandatory quality and security items are never evicted at any level.
 */
export function contextBudgetPolicy(savingLevel = 'off', budgetSetting = 'auto') {
  const level = SAVING_LEVELS.includes(savingLevel) ? savingLevel : 'off';
  const mode = CONTEXT_BUDGET_MODES.includes(budgetSetting) ? budgetSetting : 'auto';
  const base = LEVEL_BUDGETS[level];
  const maxTokens = mode === 'auto' ? base.maxTokens : EXPLICIT_BUDGET_TOKENS[mode];
  const scale = maxTokens / base.maxTokens;
  return {
    savingLevel: level,
    budgetMode: mode,
    maxTokens,
    maxFilesRead: Math.max(2, Math.min(20, Math.round(base.maxFilesRead * Math.min(1.5, Math.max(0.5, scale))))),
    maxSkills: base.maxSkills,
    maxMemories: base.maxMemories,
    maxRamExcerpts: base.maxRamExcerpts,
    excerptChars: mode === 'compact' ? Math.min(base.excerptChars, 450) : mode === 'extended' ? Math.max(base.excerptChars, 1400) : base.excerptChars,
    includeFullBody: mode === 'extended' ? true : mode === 'compact' ? false : base.includeFullBody,
    keepMandatory: true,
    estimator: 'heuristic ~3.5 chars/token (±30%)',
  };
}
