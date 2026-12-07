export const orderTakeProfitPrice = /* sql */ `
ALTER TABLE orders ADD COLUMN take_profit_price INTEGER;
`;
