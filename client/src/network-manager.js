// Admin work the Network Manager does for every app (knowledge-bank HUB_INTEGRATION.md, command E). Mileage Tracker has
// no screens of its own for it, only these links; the engines are behind /api/hub (server/src/hub.js).
const BASE = 'https://ai.lifespansoftware.com/network/';

export const MANAGED = {
  work: { hash: 'work', title: 'To-do and approvals', does: 'Approve or refuse what Claude asked for and new sign-ups; ideas and suggestions' },
  people: { hash: 'people', title: 'People', does: 'Find, approve, block or delete someone, here and in your other apps' },
  messages: { hash: 'hubinbox', title: 'Messages', does: 'Read and answer messages and problem reports' },
  announcements: { hash: 'announce', title: 'Announcements', does: 'The banner everyone sees' },
  errors: { hash: 'health:errors', title: 'Errors', does: 'Problems on the server and in the app, to resolve' },
  activity: { hash: 'health:audit', title: 'Activity log', does: 'Who changed what, and when' },
  updates: { hash: 'health:updates', title: 'Updates', does: 'Check for, install and go back to a version' },
  checklist: { hash: 'checks', title: 'Release checklist', does: "Try each release's changes and mark them Pass or Fail" },
  features: { hash: 'switches', title: 'Switches', does: 'Maintenance mode, and parts of the app on or off' },
};

export const managedUrl = (page) => `${BASE}#${MANAGED[page].hash}`;
