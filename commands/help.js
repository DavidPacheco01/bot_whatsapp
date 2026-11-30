export const nome = 'help';

export async function run(ctx) {
  await ctx.reply({
    text: [
      '*Mila Bot — comandos*',
      '',
      'No privado, pode falar com a Mila diretamente. Em grupos, marque a Mila ou responda a uma mensagem dela.',
      'Peça `pesquise ...` para buscar informações na web. Para um link externo, envie o endereço e peça para ela analisar; quando pesquisar, ela pode incluir as fontes consultadas.',
      'No grupo PUCoders, também pode perguntar sobre a Atividade Somativa 2 de Fundamentos de Programação Web.',
      'Peça lembretes em linguagem natural, por exemplo: `me avisa daqui 1h que preciso entregar a atividade`. Eles são salvos para tocar mesmo após uma reinicialização.',
      'Lembretes aceitos: de 1 minuto até 30 dias. Use minutos, horas ou dias.',
      '',
      '• `!fig` — cria figurinha de uma imagem ou figurinha animada sem som de um GIF/vídeo (até 10 segundos).',
      '• `!figsom` — cria uma figurinha animada com áudio de até 10 segundos.',
      '',
      'Envie a mídia com o comando na legenda ou responda à mídia com `!fig` ou `!figsom`.',
      'Limites de envio: imagens até 10 MB e vídeos até 15 MB.',
      'Use `!help` para ver esta lista.',
    ].join('\n'),
  });
}
