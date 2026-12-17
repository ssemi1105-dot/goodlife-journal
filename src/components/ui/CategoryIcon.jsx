import { BookOpen, Languages, LayoutGrid, Trophy } from 'lucide-react';
import { getCategoryThemeStyle } from '../../data/categoryDefinitions';
import '../category-refresh.css';

const ART = {
  video: 'film', fishing: 'fish', dining: 'burger', cooking: 'pot', exercise: 'scale',
  shopping: 'bag', meeting: 'people', game: 'game', dream: 'moon', idea: 'bulb', recipe: 'recipe',
  investment: 'chart', hospital: 'health', salary: 'coin', delivery: 'takeout', savings: 'pig',
  subscription: 'repeat', kpass: 'train', annual_leave: 'leave', workMeal: 'meal', outing: 'pin',
  domesticTravel: 'trip', overseasTravel: 'plane', vehicle: 'car', culture: 'ticket', workout: 'sport',
};

export default function CategoryIcon({ categoryId }) {
  if (categoryId === 'tft') return <span className="journal-category-icon" style={{ '--category-hue': '39' }} aria-hidden="true"><Trophy size={24} strokeWidth={2} /></span>;
  const symbol = ART[categoryId];
  if (!symbol) {
    const Icon = categoryId === 'english-tutor' ? BookOpen : categoryId === 'japanese-tutor' ? Languages : LayoutGrid;
    return <span className="journal-category-icon" style={getCategoryThemeStyle(categoryId)} aria-hidden="true"><Icon size={24} strokeWidth={1.9} /></span>;
  }
  return (
    <span className="journal-category-icon category-art" data-art={symbol} aria-hidden="true">
      <svg viewBox="0 0 56 56" focusable="false"><use href={`/goodlife-art.svg#gl-${symbol}`} /></svg>
    </span>
  );
}
