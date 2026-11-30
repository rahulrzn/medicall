export function fictionalDirectory(name, from = '09:00', to = '12:00') {
  return {
    clinic: {
      name, address: 'Fictional Tamil Nadu address', phone: '0000000098', email: 'desk@clinic.example',
      schedule: [[], [], [], [], [['08:00', '18:00']], [], []],
      appointmentPolicy: 'Fictional visits only.',
      faqs: [{ id: 'directions', question: 'How do I find the clinic?', answer: `Ask the fictional staff at ${name}.` }],
    },
    doctors: [{ id: 'desk-dentist', name: 'Dr. Synthetic', specialty: 'Dentistry', durationMinutes: 30,
      schedule: [[], [], [], [], [[from, to]], [], []] }],
  };
}
