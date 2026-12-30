// Ready-made lines a guest can pick instead of typing.
// Keep in step with the Android app (ui/QuickTexts.kt). A line must not contain a comma.
export const QUICK_TEXTS = {
  housekeeping: [
    'Clean the full room', 'Clean the washroom', 'Clean the windows', 'Sweep and mop the floor',
    'Change the bed sheets', 'Change the towels', 'Empty the dustbin', 'Dust the furniture',
    'Take away used plates', 'Bad smell in the room', 'Insects in the room',
  ],
  maintenance: [
    'AC is not cooling', 'No hot water', 'Water is leaking', 'Low water pressure', 'Toilet flush is not working',
    'Drain is blocked', 'TV is not working', 'Wi-Fi is not working', 'Light is not working', 'Fan is not working',
    'Power socket is not working', 'Door lock problem',
  ],
  amenities: [
    'Extra towels', 'Extra pillow', 'Extra blanket', 'Drinking water', 'Soap and shampoo', 'Toilet paper',
    'Toothbrush and toothpaste', 'Shaving kit', 'Slippers', 'Hangers', 'Iron and ironing board', 'Tea and coffee sachets',
  ],
  other: [
    'Too much noise nearby', 'I want to change my room', 'Problem with my bill', 'My order is late',
    'Complaint about staff', 'I need a doctor', 'Help with luggage', 'Laundry pickup', 'Wake-up call', 'Late check-out',
  ],
  food: ['Less spicy', 'Extra spicy', 'No onion and garlic', 'Jain food', 'Less oil', 'Less sugar', 'Send plates and spoons'],
  table: ['Birthday', 'Anniversary', 'High chair for a child', 'Window seat', 'Quiet table', 'Wheelchair access'],
  pool: ['Towels needed', 'Coming with children', 'Not a swimmer'],
  gym: ['Need a trainer', 'First time at a gym', 'Towels needed'],
  spa: ['Female therapist please', 'Male therapist please', 'Light pressure', 'Strong pressure', 'Back or neck pain'],
  feedback: [
    'Room was not clean', 'Washroom was not clean', 'Service was slow', 'Food was not good', 'AC or hot water problem',
    'Wi-Fi was slow', 'Too much noise', 'Staff behaviour', 'Check-in took too long',
  ],
};

// The text box is the only place the choice is kept: a line is ticked when the box contains it
// between commas or line breaks, so what the guest types by hand is never touched.
const finder = (line) => new RegExp(`(^|[,\\n])[ \\t]*${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*(?=,|\\n|$)`, 'i');

export const hasLine = (text, line) => finder(line).test(text);

export function toggleLine(text, line) {
  if (hasLine(text, line)) return text.replace(finder(line), '').replace(/^[ \t]*[,\n][ \t]*/, '');
  const start = text.trimEnd();
  if (!start) return line;
  return `${start}${start.endsWith(',') ? ' ' : ', '}${line}`;
}
