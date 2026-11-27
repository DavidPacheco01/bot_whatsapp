export const nome = 'help';

export async function run(ctx) {
  await ctx.reply({
    text: [
      '*Mila Bot — comandos*',
      '',
      '• `!fig` — cria figurinha de uma imagem ou figurinha animada sem som de um GIF/vídeo (até 10 segundos).',
      '• `!figsom` — cria uma figurinha animada de até 10 segundos com até 5 segundos do áudio do vídeo. O vídeo precisa ter áudio.',
      '',
      'Envie a mídia com o comando na legenda ou responda à mídia com `!fig` ou `!figsom`.',
      'Limites de envio: imagens até 10 MB e vídeos até 15 MB.',
      'Use `!help` para ver esta lista.',
    ].join('\n'),
  });
}
