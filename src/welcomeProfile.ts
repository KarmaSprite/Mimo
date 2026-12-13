export const profileKey = 'mimo.start.v1';

export const homeNames = { compose: '备忘 · 直接写', schedule: '日程 · 今天' };
export const roles = { none: '暂不选择', student: '学生', work: '工作者', other: '其他' };
export const routines = {
  free: { name: '不限时段', start: '00:00', end: '00:00' },
  daytime: { name: '白天 09:00–18:00', start: '09:00', end: '18:00' },
  study: { name: '学习 08:00–22:00', start: '08:00', end: '22:00' },
  late: { name: '晚间 18:00–23:00', start: '18:00', end: '23:00' },
};
export const questions = { quiet: '安静 · 折叠疑问', smart: '智能 · 显示关键问题', detail: '细致 · 附带核对提示' };

export interface Profile {
  home: keyof typeof homeNames;
  role: keyof typeof roles;
  routine: keyof typeof routines;
  questions: keyof typeof questions;
  readGuide: boolean;
}

export const defaultProfile: Profile = { home: 'schedule', role: 'none', routine: 'free', questions: 'smart', readGuide: false };

// Local preferences never carry a cloud grant or a copy of user text.
export function readProfile(): Profile | null {
  try {
    const value = JSON.parse(localStorage.getItem(profileKey) ?? 'null');
    if (!value || !Object.hasOwn(homeNames, value.home)) return null;
    return {
      home: value.home,
      role: Object.hasOwn(roles, value.role) ? value.role : 'none',
      routine: Object.hasOwn(routines, value.routine) ? value.routine : 'free',
      questions: Object.hasOwn(questions, value.questions) ? value.questions : 'smart',
      readGuide: value.readGuide === true,
    };
  } catch { return null; }
}

export function saveProfile(profile: Profile) {
  try {
    localStorage.setItem(profileKey, JSON.stringify(profile));
    window.dispatchEvent(new Event('mimo-profile'));
    return true;
  } catch { return false; }
}
