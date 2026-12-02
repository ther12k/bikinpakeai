import { expect, test } from 'bun:test'
import { createInitialDesignSettings, createInitialScreens } from '../src/model'
import { createInitialPlan, generatePlanTasks } from '../src/planning'

test('a blank project starts without sample plan or design content', () => {
  const plan = createInitialPlan('Rehearsal Studio', 'blank')

  expect(plan.overview).toBe('')
  expect(plan.requirements).toHaveLength(0)
  expect(plan.flows).toHaveLength(0)
  expect(plan.criteria).toHaveLength(0)
  expect(plan.scope).toHaveLength(0)
  expect(createInitialScreens('blank')).toHaveLength(0)
  expect(createInitialDesignSettings('blank').headline).toBe('')
})

test('a clinic project retains its original seed plan and eight screens', () => {
  const plan = createInitialPlan('Example Dental Clinic', 'clinic')

  expect(plan.overview).toContain('A thoughtful digital home for Example Dental Clinic.')
  expect(plan.overview).toContain('Help patients book with confidence')
  expect(plan.requirements.map(({ text }) => text)).toEqual(expect.arrayContaining([
    'Online appointment booking',
    'Booking confirmation & reminders',
    'Patient registration & profiles',
    'Patient dashboard',
    'Treatment records & dental history',
    'Dentist workspace',
    'Clinic schedule & availability',
    'Staff roles & permissions',
  ]))
  expect(plan.flows.map(({ name, steps }) => ({ name, steps }))).toEqual(expect.arrayContaining([
    {
      name: 'Book an appointment',
      steps: 'Explore services > Pick a time > Enter details > Confirm booking',
    },
    {
      name: 'Manage appointments',
      steps: 'Open clinic dashboard > Review schedule > Update appointment',
    },
    {
      name: 'Record a treatment',
      steps: 'Find a patient > Review history > Add treatment note > Save record',
    },
  ]))
  expect(plan.criteria).toEqual(expect.arrayContaining([
    'Patients can book without logging in.',
    'Bookings have a clear confirmation.',
    'Staff can view and update appointments.',
    'Dentists can add treatment records.',
    'Access is based on the user role.',
  ]))
  expect(plan.scope.slice(0, 4)).toEqual([true, true, true, false])
  expect(createInitialScreens('clinic')).toHaveLength(8)
})

test('a blank requirement with a clinic keyword gets a generic task title', () => {
  const project = 'Rehearsal Studio'
  const plan = createInitialPlan(project, 'blank')
  plan.requirements.push({
    id: 'rehearsal-schedule',
    text: 'Schedule a studio rehearsal',
    priority: 'High',
    branch: 'features',
    note: '',
  })

  const tasks = generatePlanTasks(plan, [], project, 'blank')
  const task = tasks.find(({ source }) => source?.id === 'requirement:rehearsal-schedule')

  expect(task?.title).toBe('Design schedule a studio rehearsal')
})
