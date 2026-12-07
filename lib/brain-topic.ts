/** Only these fixed labels can leave private support storage through the gap worker. */
export function classifyGap(question: string) {
  const topics: [RegExp, string][] = [
    [/invoice|bill(?:ing)?|receipt/i, 'invoicing'],
    [/payment|credit card|refund/i, 'payments'],
    [/schedul|reschedul|calendar|recurr|appointment/i, 'scheduling'],
    [/quot|estimat/i, 'quotes'],
    [/lead|pipeline/i, 'leads'],
    [/customer|client|contact/i, 'customers'],
    [/message|email|text|sms/i, 'communications'],
    [/employee|staff|permission|role|user/i, 'team-access'],
    [/login|log in|sign in|password/i, 'sign-in'],
    [/report|analytic/i, 'reports'],
    [/setup|set up|onboard/i, 'getting-started'],
  ];
  const intents: [RegExp, string][] = [
    [
      /error|fail|broken|unable|cannot|can't|won't|missing|troubleshoot/i,
      'troubleshoot',
    ],
    [/chang|edit|updat|reschedul/i, 'change'],
    [/cancel|remov|delet/i, 'remove'],
    [/creat|add|new|set up/i, 'create'],
    [/find|where|view|locat/i, 'find'],
  ];
  return {
    area: topics.find(([pattern]) => pattern.test(question))?.[1] ?? 'general',
    intent:
      intents.find(([pattern]) => pattern.test(question))?.[1] ?? 'understand',
  };
}
