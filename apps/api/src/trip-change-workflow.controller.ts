import {Body,Controller,Get,Header,Headers,Inject,Param,Post} from '@nestjs/common';
import {AuthService} from './auth.service.js';
import {TripChangeWorkflowService} from './trip-change-workflow.service.js';
@Controller('trip-changes')
export class TripChangeWorkflowController {
 constructor(@Inject(AuthService) private readonly auth:AuthService,@Inject(TripChangeWorkflowService) private readonly workflows:TripChangeWorkflowService){}
 @Header('Cache-Control','no-store') @Get() async list(@Headers('authorization') h?:string){return this.workflows.run(await this.auth.authenticate(h),'LIST');}
 @Header('Cache-Control','no-store') @Get(':id') async get(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.workflows.run(await this.auth.authenticate(h),'GET',id);}
 @Post(':id/submit') async submit(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'SUBMIT',id,b);}
 @Post(':id/review') async review(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'REVIEW',id,b);}
 @Post(':id/cancel') async cancel(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'CANCEL',id,b);}
 @Post(':id/choices') async choose(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'CHOOSE',id,b);}
 @Header('Cache-Control','no-store') @Get(':id/preflight') async preflight(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.workflows.run(await this.auth.authenticate(h),'PREFLIGHT_GET',id);}
 @Post(':id/coordination') async coordinate(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'COORDINATE',id,b);}
 @Post(':id/checkpoints') async checkpoint(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'CHECKPOINT',id,b);}
 @Post(':id/preflight') async recordPreflight(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'PREFLIGHT_RECORD',id,b);}
 @Header('Cache-Control','no-store') @Get(':id/simulation') async simulation(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.workflows.run(await this.auth.authenticate(h),'SIMULATION_GET',id);}
 @Post(':id/simulation') async recordSimulation(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'SIMULATION_RECORD',id,b);}
 @Header('Cache-Control','no-store') @Get(':id/drills') async drills(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.workflows.run(await this.auth.authenticate(h),'DRILL_GET',id);}
 @Post(':id/drills') async createDrill(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'DRILL_CREATE',id,b);}
 @Post(':id/drills/advance') async advanceDrill(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'DRILL_ADVANCE',id,b);}
 @Post(':id/drills/resume') async resumeDrill(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'DRILL_RESUME',id,b);}
 @Post(':id/drills/rollback') async rollbackDrill(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'DRILL_ROLLBACK',id,b);}
 @Header('Cache-Control','no-store') @Get(':id/execution') async execution(@Headers('authorization') h:string|undefined,@Param('id') id:string){return this.workflows.run(await this.auth.authenticate(h),'EXECUTION_GET',id);}
 @Post(':id/execution') async execute(@Headers('authorization') h:string|undefined,@Param('id') id:string,@Body() b:unknown){return this.workflows.run(await this.auth.authenticate(h),'EXECUTION_COMMIT',id,b);}
}
