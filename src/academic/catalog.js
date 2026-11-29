export const ACADEMIC_GROUP_NAME = 'PUCoders | Grupo T.I 💻';

export const ACADEMIC_ASSIGNMENTS = [
  {
    id: 'ads-fpw-somativa-2-2026-11-30',
    course: 'Fundamentos de Programação Web',
    title: 'Atividade Somativa 2 (Semana 8)',
    dueDate: '2026-11-30',
    dueTime: '23:59',
    timeZone: 'America/Sao_Paulo',
    reminders: [
      {
        id: 'day-before',
        daysBefore: 1,
        text: 'Gente, amanhã (30/11) é o prazo final para enviar a Atividade Somativa 2 (Semana 8) de Fundamentos de Programação Web, até 23h59 (horário de Brasília). Não esqueçam de clicar em *Enviar resposta* e aguardar o comprovante: *Salvar* deixa a atividade só como rascunho.',
      },
      {
        id: 'due-day',
        daysBefore: 0,
        text: 'Bom dia, gente! Passando para lembrar que *hoje (30/11) vence a Atividade Somativa 2 (Semana 8) de Fundamentos de Programação Web, às 23h59 (horário de Brasília)*. Confiram se clicaram em *Enviar resposta* e aguardem o comprovante; *Salvar* deixa a atividade como rascunho.',
      },
    ],
    context: [
      'Curso/disciplina: Fundamentos de Programação Web.',
      'Atividade: Somativa 2 (Semana 8), vale 10 pontos; a plataforma informa 5 tentativas e considera a maior nota.',
      'Objetivo: criar uma aplicação web full stack com front-end integrado a back-end, usando HTML, CSS, JavaScript, SQL e PHP. Frameworks CSS como W3.CSS ou Bootstrap são opcionais.',
      'Requisitos: escolher um domínio de negócio; criar base MySQL com pelo menos duas tabelas em relacionamento 1:N e dados para demonstrar CRUD; manter cadastro de usuário e senha protegida conforme a orientação; implementar login e restringir as funcionalidades a usuários autenticados; oferecer INSERT, SELECT, UPDATE e DELETE pela interface.',
      'Vídeo de defesa: até 10 minutos, primeiro apresentar-se em vídeo e depois narrar a demonstração. Mostrar a aplicação via servidor HTTP local, domínio escolhido, estrutura e dados do MySQL, autenticação válida e inválida, cadastro, logout, interface, validações e as quatro operações de CRUD.',
      'Entrega: arquivos do site em um único ZIP e vídeo MP4 hospedado como link não listado no YouTube.',
      'Prazo informado: 30/11/2026 às 23h59, horário de Brasília. A plataforma informa que “Salvar” cria apenas rascunho; é preciso clicar em “Enviar resposta” e aguardar o comprovante de entrega.',
      'Fonte: material “Orientação - Atividade Somativa 2” e tela “Entrega da Atividade Somativa 2 (Semana 8)” enviados pelo estudante.',
    ].join('\n'),
  },
];

const ACADEMIC_QUERY = /\b(?:fundamentos de programa[cç][aã]o web|programa[cç][aã]o web|somativa(?:\s+2)?|php|mysql|crud|full[ -]?stack|front[ -]?end|back[ -]?end)\b/i;

export function academicContextFor(text) {
  if (typeof text !== 'string' || !ACADEMIC_QUERY.test(text)) return '';
  return [
    'INFORMAÇÕES ACADÊMICAS CONFIRMADAS PARA CONSULTA:',
    ...ACADEMIC_ASSIGNMENTS.map(item => item.context),
    'Responda somente com base nestes dados quando a pergunta for sobre esta atividade de Fundamentos de Programação Web. Se perguntarem algo não descrito aqui, diga que o material enviado não informa. Não misture esta atividade com outras disciplinas.',
  ].join('\n\n');
}
