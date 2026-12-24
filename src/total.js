import isNumber from 'is-number';
export const total = (list) => list.filter(isNumber).reduce((a, b) => a + Number(b), 0);
