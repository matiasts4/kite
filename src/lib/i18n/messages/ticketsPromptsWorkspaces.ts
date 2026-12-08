import { defineMessages, getAppLocale, translate, type AppLocale } from '../core';
import { ticketsPromptsWorkspacesEn } from './ticketsPromptsWorkspaces.en';
import { ticketsPromptsWorkspacesEs } from './ticketsPromptsWorkspaces.es';

export const ticketsPromptsWorkspacesMessages = defineMessages({
  en: ticketsPromptsWorkspacesEn,
  es: ticketsPromptsWorkspacesEs,
});

export function getTicketStateLabel(state: string, locale: AppLocale = getAppLocale()): string {
  switch (state) {
    case 'To Do':
    case 'Todo':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketStateToDo', undefined, locale);
    case 'In Progress':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketStateInProgress', undefined, locale);
    case 'Review':
    case 'In Review':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketStateReview', undefined, locale);
    case 'Done':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketStateDone', undefined, locale);
    default:
      return state;
  }
}

export function getTicketPriorityLabel(
  priority: string | number,
  locale: AppLocale = getAppLocale(),
  noneLabel: 'No priority' | 'None' = 'No priority'
): string {
  if (typeof priority === 'number') {
    switch (priority) {
      case 1:
        return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityUrgent', undefined, locale);
      case 2:
        return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityHigh', undefined, locale);
      case 3:
        return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityNormal', undefined, locale);
      case 4:
        return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityLow', undefined, locale);
      default:
        return translate(
          ticketsPromptsWorkspacesMessages,
          noneLabel === 'None' ? 'ticketPriorityOptionNone' : 'ticketPriorityNone',
          undefined,
          locale
        );
    }
  }
  switch (priority) {
    case 'Urgent':
    case '1':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityUrgent', undefined, locale);
    case 'High':
    case '2':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityHigh', undefined, locale);
    case 'Medium':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityMedium', undefined, locale);
    case 'Normal':
    case '3':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityNormal', undefined, locale);
    case 'Low':
    case '4':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityLow', undefined, locale);
    case 'None':
      return translate(ticketsPromptsWorkspacesMessages, 'ticketPriorityOptionNone', undefined, locale);
    case 'No priority':
    case '0':
      return translate(
        ticketsPromptsWorkspacesMessages,
        noneLabel === 'None' ? 'ticketPriorityOptionNone' : 'ticketPriorityNone',
        undefined,
        locale
      );
    default:
      return priority;
  }
}

export function getExecutionStateLabel(state: string, locale: AppLocale = getAppLocale()): string {
  switch (state) {
    case 'preparing':
      return translate(ticketsPromptsWorkspacesMessages, 'execStatePreparing', undefined, locale);
    case 'queued':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateQueued', undefined, locale);
    case 'running':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateRunning', undefined, locale);
    case 'validating':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateValidating', undefined, locale);
    case 'waitingForInput':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateWaitingForInput', undefined, locale);
    case 'cancelRequested':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateCancelRequested', undefined, locale);
    case 'succeeded':
    case 'done':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateSucceeded', undefined, locale);
    case 'needsReview':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateNeedsReview', undefined, locale);
    case 'failed':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateFailed', undefined, locale);
    case 'cancelled':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateCancelled', undefined, locale);
    case 'interrupted':
      return translate(ticketsPromptsWorkspacesMessages, 'execStateInterrupted', undefined, locale);
    default:
      return state;
  }
}

export function getPromptCategoryLabel(category: string, locale: AppLocale = getAppLocale()): string {
  switch (category) {
    case 'All':
      return translate(ticketsPromptsWorkspacesMessages, 'promptsCategoryAll', undefined, locale);
    case 'Code':
      return translate(ticketsPromptsWorkspacesMessages, 'promptsCategoryCode', undefined, locale);
    case 'Review':
      return translate(ticketsPromptsWorkspacesMessages, 'promptsCategoryReview', undefined, locale);
    case 'Agent':
      return translate(ticketsPromptsWorkspacesMessages, 'promptsCategoryAgent', undefined, locale);
    case 'Refactor':
      return translate(ticketsPromptsWorkspacesMessages, 'promptsCategoryRefactor', undefined, locale);
    case 'Docs':
      return translate(ticketsPromptsWorkspacesMessages, 'promptsCategoryDocs', undefined, locale);
    default:
      return category;
  }
}
