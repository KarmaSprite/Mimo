import { useId, type CSSProperties } from 'react';
import type { Pin } from './activity';

const finishes = {
  weekly: ['#c5f9ff', '#09b9ad', '#125582'],
  done: ['#c1ffcd', '#17b493', '#065457'],
  daily: ['#ffe495', '#fa7b42', '#a63052'],
  focus: ['#a4f2ff', '#4179ef', '#2b338b'],
  record: ['#ffcefa', '#a566e5', '#5a3897'],
  dawn: ['#fff6ae', '#ffa039', '#c44f36'],
  night: ['#c3d6ff', '#696aca', '#152a5f'],
  return: ['#adffe6', '#1cabbc', '#285592'],
};
const motifs = {
  weekly: 'M49 28A22 22 0 1 0 71 50 M40 48 49 57 70 33',
  done: 'M31 50 44 63 70 36',
  daily: 'M25 51H35L42 34 51 67 59 41 65 51H75',
  focus: 'M50 28V34 M72 50H66 M50 72V66 M28 50H34 M40 60 46 46 60 40 54 54Z',
  record: 'M33 65 37 51 58 30Q62 26 66 30L70 34Q74 38 70 42L49 63 33 65M39 50 50 61 M55 35 65 45M59 66H70',
  dawn: 'M28 58H72 M36 58A14 14 0 0 1 64 58 M50 30V35 M29 38 33 42 M71 38 67 42 M39 67H61',
  night: 'M45 29A22 22 0 1 0 71 56 20 20 0 0 1 45 29 M64 30V42 M58 36H70',
  return: 'M29 44Q35 27 52 29A21 21 0 1 1 32 61 M28 32V46H42 M43 51 49 57 60 45',
};
const silhouettes = {
  weekly: 'M45 5Q50 1 55 5L78 11Q86 13 89 22L96 45Q98 50 96 55L89 78Q86 87 78 89L55 96Q50 98 45 96L22 89Q13 87 11 78L4 55Q2 50 4 45L11 22Q13 13 22 11Z',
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

const weeklyMarks = [
  motifs.weekly,
  'M43 27H57 M50 27V34 M63 39 68 34 M50 34A19 19 0 1 0 50.01 34 M50 44V53L58 57',
  'M32 32H57 M32 44H48 M32 56H40 M32 68H37 M45 68 48 57 67 38 75 46 56 65Z M61 44 69 52',
];

const engravings = {
  done: trails, weekly: weeklyMarks,
  daily: [
    motifs.daily,
    'M49 59V29Q69 35 65 48 M49 59A10 8 -22 1 1 48.98 58.98',
    'M43 61V35L68 29V55 M43 44 68 38 M43 61A8 7 0 1 1 42.99 60.99 M68 55A8 7 0 1 1 67.99 54.99',
    'M26 45V55 M34 35V64 M42 41V58 M50 26V69 M58 37V62 M66 32V66 M74 44V55',
  ],
  focus: [
    motifs.focus,
    'M50 65C35 65 29 56 29 45Q42 45 50 60Q58 45 71 45C71 56 65 65 50 65 M42 41Q43 35 50 26Q57 35 58 41',
    'M26 44Q32 50 38 44T50 44T62 44T74 44 M32 55Q38 49 44 55T56 55T68 55 M42 65Q49 61 58 65 M50 24V34 M45 30 50 35 55 30',
    'M50 51C38 27 21 44 31 57C38 66 47 54 50 49C62 25 79 42 69 55C62 64 53 54 50 51Z',
    'M46 30Q48 46 64 49Q48 51 46 68Q44 51 28 49Q44 46 46 30Z M60 30V40M55 35H65 M64 57V65M60 61H68',
  ],
  record: [
    motifs.record,
    'M37 30H64Q69 30 69 35V65H37Q31 65 31 59V36Q31 30 37 30Z M32 59Q32 55 37 55H69 M42 31V55 M51 40H60',
    'M50 38Q41 30 27 33V62Q41 59 50 67Q59 59 73 62V33Q59 30 50 38V67',
    'M30 31H41V65H30Z M41 39H51V65H41 M54 33 63 30 73 62 63 65Z M29 66H74 M32 41H39',
  ],
  dawn: [motifs.dawn], night: [motifs.night], return: [motifs.return],
};

function enamel(pin: Pin) {
  if (pin.series === 'done') return journey[pin.tier];
  if (pin.series === 'weekly') return [finishes.weekly, finishes.focus, finishes.record][pin.tier];
  return finishes[pin.series];
}

export function Medal({ pin, earned, preview = false, reveal = false }: {
  pin: Pin; earned: boolean; preview?: boolean; reveal?: boolean;
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const url = (name: string) => 'url(#' + id + name + ')';
  const shape = pin.series in silhouettes ? silhouettes[pin.series as keyof typeof silhouettes] : rosette;
  const color = earned || preview;
  const [pale, bright, shade] = color ? enamel(pin) : ['#ffffff', '#ededed', '#b7b7b7'];
  const gold = color && pin.tier >= 2;
  const metal = gold ? ['#fffbd5', '#b6742e', '#ffdd86', '#754724'] : ['#ffffff', '#929292', '#ececec', '#515151'];
  const glyph = engravings[pin.series][pin.tier];
  const level = ['done', 'daily', 'focus', 'record'].includes(pin.series);
  return <svg className="mimo-medal" data-earned={earned} data-color={color} aria-hidden="true" viewBox="0 0 100 104">
    <defs>
      <linearGradient id={id+'rim'} x1=".22" x2=".68" y2="1">
        {['0%', '17%', '31%', '47%', '68%', '87%', '100%'].map((offset, i) =>
          <stop key={offset} offset={offset} stopColor={metal[[0,2,1,0,2,3,2][i]]} />)}
      </linearGradient>
      <linearGradient id={id+'face'} x1=".17" y1="0" x2=".73" y2="1">
        <stop stopColor={pale}/><stop offset=".46" stopColor={bright}/><stop offset="1" stopColor={shade}/>
      </linearGradient>
      <linearGradient id={id+'ink'} x1="0" y1="0" x2=".25" y2="1">
        <stop stopColor={color ? '#fff' : '#282828'}/><stop offset="1" stopColor={color ? metal[2] : '#626262'}/>
      </linearGradient>
      {reveal && <linearGradient id={id+'sheen'}>
        <stop stopColor="white" stopOpacity="0"/>
        <stop offset=".5" stopColor="white" stopOpacity=".67"/>
        <stop offset="1" stopColor="white" stopOpacity="0"/>
      </linearGradient>}
      <clipPath id={id+'cut'}><path d={shape}/></clipPath>
    </defs>
    <path d={shape} fill={metal[3]} transform="translate(0 2.3)" />
    <path d={shape} fill={url('rim')} stroke={metal[0]} strokeWidth=".7"/>
    <g transform="translate(4 4) scale(.92)" clipPath={url('cut')}>
      <path d={shape} fill={url('face')} stroke={color ? shade : '#909090'} strokeWidth="2"/>
      <path d="M0 0H100V14Q44 19 0 67Z" fill="white" opacity={color ? '.08' : '.35'}/>
      <path d={shape} transform="translate(4 4) scale(.92)" fill="none" stroke={color ? pale : '#fff'} opacity=".75" strokeWidth=".9"/>
      {pin.series === 'weekly' && Array.from({ length: 7 }, (_, i) =>
        <circle key={i} cx="50" cy="14" r="1.8" transform={'rotate(' + i * 360 / 7 + ' 50 50)'} fill={url('ink')}/>)}
    </g>
    <g fill="none" strokeLinecap="round" strokeLinejoin="round"
      strokeWidth={pin.series === 'done' ? [9, 6, 4.4, 4.2, 4, 4.7][pin.tier] : pin.tier > 0 ? 4 : 4.6}>
      <path d={glyph} stroke={color ? shade : 'white'} transform="translate(0 1.6)" opacity=".8"/>
      <path d={glyph} stroke={url('ink')}/>
    </g>
    {level && Array.from({ length: pin.tier + 1 }, (_, i) =>
      <circle key={i} cx={50 + (i - pin.tier / 2) * 5.7} cy={pin.series === 'focus' ? 80 : 77}
        r="1.65" fill={color ? metal[0] : '#565656'} />)}
    {reveal && <g clipPath={url('cut')}>
      <g transform="skewX(-21)">
        <rect className="pin-sheen" x="-38" width="34" height="105" fill={url('sheen')}/>
      </g>
    </g>}
  </svg>;
}

// Only a fresh award or an explicit replay mounts the reveal. The resting
// medal has the same shape, finish and size as the one on the shelf.
export function UnlockMedal({ pin }: { pin: Pin }) {
  return <span className="pin-unlock" aria-hidden="true" style={{ '--enamel': enamel(pin)[1] } as CSSProperties}>
    <span className="pin-cast"><Medal pin={pin} earned reveal/></span>
    <svg className="pin-glints" viewBox="0 0 100 104">
      {[[87, 16, 8], [7, 65, 6], [77, 89, 5]].map(([x, y, r]) =>
        <g key={x} transform={'translate(' + x + ' ' + y + ') scale(' + r + ')'}>
          <path d="M0 -1.35Q.12 -.16 1 0Q.12 .16 0 1.35Q-.12 .16 -1 0Q-.12 -.16 0 -1.35Z"/>
        </g>)}
    </svg>
  </span>;
}
