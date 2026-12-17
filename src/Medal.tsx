import { useId } from 'react';
import type { Pin } from './activity';

const finishes = {
  done: ['#c1ffcd', '#17b493', '#065457'],
  daily: ['#ffe495', '#fa7b42', '#a63052'],
  focus: ['#a4f2ff', '#4179ef', '#2b338b'],
  record: ['#ffcefa', '#a566e5', '#5a3897'],
  dawn: ['#fff6ae', '#ffa039', '#c44f36'],
  night: ['#c3d6ff', '#696aca', '#152a5f'],
  return: ['#adffe6', '#1cabbc', '#285592'],
};
const motifs = {
  done: 'M31 50 44 63 70 36',
  daily: 'M25 51H35L42 34 51 67 59 41 65 51H75',
  focus: 'M50 28V34 M72 50H66 M50 72V66 M28 50H34 M40 60 46 46 60 40 54 54Z',
  record: 'M33 65 37 51 58 30Q62 26 66 30L70 34Q74 38 70 42L49 63 33 65M39 50 50 61 M55 35 65 45M59 66H70',
  dawn: 'M28 58H72 M36 58A14 14 0 0 1 64 58 M50 30V35 M29 38 33 42 M71 38 67 42 M39 67H61',
  night: 'M45 29A22 22 0 1 0 71 56 20 20 0 0 1 45 29 M64 30V42 M58 36H70',
  return: 'M29 44Q35 27 52 29A21 21 0 1 1 32 61 M28 32V46H42 M43 51 49 57 60 45',
};
const silhouettes = {
  done: 'M50 4 A46 46 0 1 1 49.99 4Z',
  daily: 'M40 7Q50 2 60 7L83 20Q91 24 91 34V66Q91 76 83 80L60 93Q50 98 40 93L17 80Q9 76 9 66V34Q9 24 17 20Z',
  focus: 'M50 3C62 3 97 38 97 50S62 97 50 97 3 62 3 50 38 3 50 3Z',
  record: 'M28 8H72Q92 8 92 28V72Q92 92 72 92H28Q8 92 8 72V28Q8 8 28 8Z',
};
const rosette = 'M50 4 Q61 0 69 11 Q85 10 89 30 Q104 43 94 58 Q96 76 78 82 Q70 99 50 94 Q30 99 22 82 Q4 76 6 58 Q-4 43 11 30 Q15 10 31 11 Q39 0 50 4Z';

// Each longer path brings a different landmark into view.
const trails = [
  motifs.done,
  'M29 53 39 63 58 40 M51 61 54 64 75 38',
  'M28 64 45 33 62 64H28 M51 44 59 37 73 64H62 M38 46 45 50 51 45',
  'M28 62 45 31 62 62 M53 45 59 36 74 62 M27 68H74 M63 24V30 M60 27H66',
  'M28 66 46 32 63 66 M53 46 61 36 74 66 M39 45 46 50 52 45 M46 33V22L59 25 46 30',
  'M30 66H70L74 38 60 50 50 30 40 50 26 38Z M33 58H67 M50 42V49',
];
const journey = [
  finishes.done, ['#a6fff2', '#1196b6', '#154b80'], ['#eeffc9', '#4db074', '#165455'],
  ['#ffddb9', '#ed7547', '#9d364d'], ['#d6deff', '#7566d0', '#4a257e'], ['#fff1bd', '#ee9924', '#a44818'],
];

export function Medal({ pin, earned }: { pin: Pin; earned: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const url = (name: string) => 'url(#' + id + name + ')';
  const shape = pin.series in silhouettes ? silhouettes[pin.series as keyof typeof silhouettes] : rosette;
  const [pale, bright, shade] = pin.series === 'done' ? journey[pin.tier] : finishes[pin.series];
  const gold = pin.tier >= 2;
  const metal = gold ? ['#fffbd5', '#ce8c3e', '#ffdd86', '#8a5629'] : ['#ffffff', '#8494ac', '#ecf7ff', '#586983'];
  const glyph = pin.series === 'done' ? trails[pin.tier] : motifs[pin.series];
  return <svg className="mimo-medal" data-earned={earned} aria-hidden="true" viewBox="0 0 100 104">
    <defs>
      <linearGradient id={id+'rim'} x2=".68" y2="1">
        {['0%', '19%', '33%', '52%', '71%', '81%', '100%'].map((offset, i) =>
          <stop key={offset} offset={offset} stopColor={metal[[0,2,1,0,2,3,2][i]]} />)}
      </linearGradient>
      <linearGradient id={id+'face'} x1=".25" y1="0" x2=".72" y2="1">
        <stop stopColor={pale}/><stop offset=".35" stopColor={bright}/><stop offset="1" stopColor={shade}/>
      </linearGradient>
      <clipPath id={id+'cut'}><path d={shape}/></clipPath>
    </defs>
    <path d={shape} fill={metal[3]} transform="translate(0 3)" />
    <path d={shape} fill={url('rim')} stroke={metal[0]} strokeWidth=".7"/>
    <g transform="translate(5 5) scale(.9)" clipPath={url('cut')}>
      <path d={shape} fill={url('face')} stroke={shade} strokeWidth="3"/>
      {Array.from({ length: 12 + pin.tier * 4 }, (_, i) =>
        <path key={i} d="M50 50 44 0H54Z" transform={'rotate(' + i * 360 / (12 + pin.tier * 4) + ' 50 50)'} fill="white" opacity=".095"/>)}
      <path d="M0 2H100V19Q46 18 0 76Z" fill="white" opacity=".18"/>
      <path d={shape} transform="translate(4 4) scale(.92)" fill="none" stroke={pale} strokeWidth="1.2"/>
    </g>
    <g fill="none" strokeLinecap="round" strokeLinejoin="round"
      strokeWidth={pin.series === 'done' ? [10, 7, 4.4, 4.2, 4, 4.7][pin.tier] : 4.8}>
      <path d={glyph} stroke={shade} transform="translate(0 2.4)" />
      <path d={glyph} stroke={gold ? '#fff5c7' : 'white'} />
    </g>
    {Array.from({ length: pin.tier + 1 }, (_, i) =>
      <circle key={i} cx={50 + (i - pin.tier / 2) * 5.7} cy="78" r="1.65" fill={metal[0]} />)}
  </svg>;
}
