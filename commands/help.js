export const nome = 'help';
export const aliases = ['ajuda', 'comandos'];

export async function run(ctx) {
  await ctx.reply({
    text: [
      '*Mila Bot — comandos*',
      '',
      '• `!fig` — cria figurinha de uma imagem ou figurinha animada sem som de um GIF/vídeo.',
      '• `!figsom` — cria uma figurinha animada com o áudio embutido do vídeo (até 5 segundos). O vídeo precisa ter áudio.',
      '',
      'Envie a mídia com o comando na legenda ou responda à mídia com `!fig` ou `!figsom`.',
      'Limites de envio: imagens até 10 MB e vídeos até 15 MB.',
      'Use `!help` ou `!ajuda` para ver esta lista.',
    ].join('\n'),
  });
}
