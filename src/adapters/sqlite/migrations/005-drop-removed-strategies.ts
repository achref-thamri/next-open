const removed = "('claude_patient', 'claude_close_stop', 'claude_time_exit')";

export const dropRemovedStrategies = /* sql */ `
DELETE FROM shadow_fills WHERE strategy IN ${removed};
DELETE FROM shadow_orders WHERE strategy IN ${removed};
DELETE FROM shadow_snapshots WHERE strategy IN ${removed};
DELETE FROM shadow_portfolios WHERE strategy IN ${removed};
`;
